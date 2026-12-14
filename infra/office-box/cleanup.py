#!/usr/bin/env python3
"""
Office box cleanup (runs ON the office PC, as root, every 5 minutes by office-mail-cleanup.timer).

The mail server writes its backups here "add-only": it can add backups, never delete them (a hacked mail server
can't wipe them). So this PC deletes old backups itself, with the limits and the cleanup time set on the
Backups page of the mail server:
  1. GET  <MAIL_SERVER>/admin-api/officebox/policy   (OFFICEBOX_TOKEN)  -> locations, limits, cleanup time
  2. at the cleanup time (once a night, or --now): restic forget + prune on <REPO_ROOT>/<repo>, same rules as the server
  3. POST <MAIL_SERVER>/admin-api/officebox/report   -> kept / removed / error (shown on the Backups page, alerts)

Config: cleanup.env next to this file (or the file given with --config):
  MAIL_SERVER=https://mail.company.test
  OFFICEBOX_TOKEN=...            this box's token: same as OFFICEBOX_<n>_TOKEN in the mail server's infra/.env
                                 (n = the login set its locations use; the first version's OFFICEBOX_TOKEN = set 1).
                                 The mail server gives each box only the locations of its own set.
  REPO_ROOT=/srv/restic          the REST server's data folder
  RESTIC_PASSWORD=...            same as RESTIC_PASSWORD in the mail server's infra/.env
  INSECURE_TLS=0                 1 only on the laptop (self-signed certificate)
Uses choose_kept() from the mail server's runner.py (copied next to this file), so both sides keep the same backups.
"""
import datetime as dt
import json
import os
import ssl
import subprocess
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
for p in (HERE, HERE.parent / "backup"):          # runner.py: next to this file (office PC) or ../backup (laptop)
    if (p / "runner.py").exists():
        sys.path.insert(0, str(p))
        break
from runner import choose_kept   # noqa: E402

STATE = HERE / "cleanup-state.json"                # when each location was last cleaned up
WINDOW_HOURS = 4                                   # a missed cleanup is made up within 4 hours


def config():
    path = Path(sys.argv[sys.argv.index("--config") + 1]) if "--config" in sys.argv else HERE / "cleanup.env"
    out = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    for k in ("MAIL_SERVER", "OFFICEBOX_TOKEN", "REPO_ROOT", "RESTIC_PASSWORD"):
        if not out.get(k):
            sys.exit(f"{k} is missing in {path}")
    return out


def call(c, method, path, body=None):
    req = urllib.request.Request(c["MAIL_SERVER"].rstrip("/") + "/admin-api/officebox" + path, method=method,
                                 data=json.dumps(body).encode() if body is not None else None)
    req.add_header("Authorization", f"Bearer {c['OFFICEBOX_TOKEN']}")
    req.add_header("Content-Type", "application/json")
    ctx = ssl._create_unverified_context() if c.get("INSECURE_TLS") == "1" else None
    with urllib.request.urlopen(req, timeout=30, context=ctx) as r:
        return json.loads(r.read() or b"{}")


def restic(c, repo, *args):
    r = subprocess.run(["restic", "-r", repo, *args], env={**os.environ, "RESTIC_PASSWORD": c["RESTIC_PASSWORD"]},
                       stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if r.returncode != 0:
        raise RuntimeError((r.stderr.decode(errors="replace").strip().splitlines() or [f"exit code {r.returncode}"])[-1][:300])
    return r.stdout.decode(errors="replace")


def due(loc, state, now):
    h, m = map(int, loc["cleanupAt"].split(":"))
    at = now.replace(hour=h, minute=m, second=0, microsecond=0)
    if at > now:
        at -= dt.timedelta(days=1)                # e.g. 23:30 when it's 00:10: yesterday's
    last = state.get(loc["id"])
    return now < at + dt.timedelta(hours=WINDOW_HOURS) and (not last or dt.datetime.fromisoformat(last) < at)


def clean(c, loc, schedule):
    repo = str(Path(c["REPO_ROOT"]) / loc["repo"])
    if not (Path(repo) / "config").exists():
        # Never report "kept nothing" (the page would mark every backup as removed): say what is wrong instead
        raise RuntimeError(f"No backup set found at {repo} (check REPO_ROOT in cleanup.env; or no backup reached the office box yet)")
    snaps = json.loads(restic(c, repo, "snapshots", "--json") or "[]")
    is_archive = lambda x: "archive" in (x.get("tags") or [])
    roles = choose_kept([x for x in snaps if not is_archive(x)], loc["keep"], schedule or {}, nightly_only=loc.get("nightlyOnly", True))
    for x in sorted([x for x in snaps if is_archive(x)], key=lambda x: x["time"], reverse=True)[:max(1, loc["keep"].get("archive", 7))]:
        roles[x["id"]] = ["archive"]
    drop = [x["id"] for x in snaps if x["id"] not in roles]
    for i in range(0, len(drop), 100):
        restic(c, repo, "forget", *drop[i:i + 100])
    if drop:
        restic(c, repo, "prune")
    size = json.loads(restic(c, repo, "stats", "--mode", "raw-data", "--json")).get("total_size", 0)
    return {"ok": True, "kept": {i[:8]: r for i, r in roles.items()}, "removed": len(drop), "repoSize": size, "snapshotCount": len(snaps) - len(drop)}


def main():
    c = config()
    policy = call(c, "GET", "/policy")
    state = json.loads(STATE.read_text()) if STATE.exists() else {}
    now = dt.datetime.now()
    for loc in policy.get("locations", []):
        if "--now" not in sys.argv and not due(loc, state, now):
            continue
        print(f"{now:%Y-%m-%d %H:%M} cleanup {loc['name']} ({loc['repo']})")
        try:
            result = clean(c, loc, policy.get("schedule"))
        except Exception as e:
            result = {"ok": False, "error": str(e)[:450]}
        print(json.dumps({k: v for k, v in result.items() if k != "kept"}))
        call(c, "POST", "/report", {"locationId": loc["id"], **result})
        state[loc["id"]] = now.isoformat(timespec="seconds")
        STATE.write_text(json.dumps(state, indent=2))


if __name__ == "__main__":
    main()
