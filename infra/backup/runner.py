#!/usr/bin/env python3
"""
Office mail: automatic backups.

Started every 5 minutes by a systemd timer (office-mail-backup.timer). Each time it decides
whether a backup is due, using settings.json (edited in Admin > Backups):
  - "Back up now" / "Full backup" asked in the admin page -> run it (type: manual)
  - nightly time reached and no nightly backup today         -> nightly (with a short pause if switched on)
  - last successful backup older than the interval            -> quick (no pause)
Each LOCATION receives only the types ticked for it (quick / nightly / manual) and has its own
"Saved backups limit". Results go to status.json (admin page + notifications) and logs/YYYY-MM-DD.log.

What is saved: both Postgres databases (Stalwart + Keycloak), the Stalwart data and config volumes,
the admin-api volume (audit log, sender rules, quarantine) and these backup settings. Encrypted by
restic with RESTIC_PASSWORD from infra/.env.
"""
import datetime as dt
import fcntl
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
from pathlib import Path

BASE = Path(__file__).resolve().parent          # infra/backup
INFRA = BASE.parent                             # infra
SETTINGS = BASE / "settings.json"
STATUS = BASE / "status.json"
RUN_NOW = BASE / "run-now.json"
LOGS = BASE / "logs"
CHECK = BASE / "location-check.json"           # folder check per location (shown on the admin page)
CLEANUP = BASE / "cleanup.json"                 # when each location last applied its Saved backups limit

DEFAULT_KEEP = {"interval": 6, "daily": 7, "weekly": 4, "monthly": 12, "yearly": 0}
DEFAULTS = {
    "schedule": {"intervalHours": 4, "nightlyAt": "02:00", "nightlyPause": True},
    "locations": [{
        "id": "local", "name": "Default backup", "isDefault": True,
        "path": str(Path.home() / "backups" / "restic-repo"), "enabled": True,
        "use": {"quick": True, "nightly": True, "manual": True}, "keep": DEFAULT_KEEP,
    }],
    "notify": {"report": True, "alert": True},
    "composeProject": "infra",
}
NIGHTLY_WINDOW_HOURS = 4   # a missed nightly backup is only made up within 4 h (never in office hours)
TYPE_OF = {"scheduled": "quick", "nightly": "nightly", "manual": "manual"}


def load_json(path, default):
    try:
        return json.loads(path.read_text())
    except Exception:
        return default


def save_json(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2))
    os.chmod(tmp, 0o664)
    tmp.replace(path)


def settings():
    raw = load_json(SETTINGS, None)
    if raw and "location" in raw:   # first version (one location): convert
        k = raw.get("keep", {})
        raw = {
            "schedule": {"intervalHours": raw.get("intervalHours", 4), "nightlyAt": raw.get("nightlyAt", "02:00"),
                         "nightlyPause": raw.get("nightlyPause", True)},
            "locations": [{**DEFAULTS["locations"][0], "path": raw["location"],
                           "keep": {"interval": k.get("last", 6), "daily": k.get("daily", 7), "weekly": k.get("weekly", 4),
                                    "monthly": k.get("monthly", 12), "yearly": k.get("yearly", 0)}}],
            "notify": {"report": raw.get("notify", {}).get("success", True), "alert": raw.get("notify", {}).get("failure", True)},
            "composeProject": raw.get("composeProject", "infra"),
        }
        save_json(SETTINGS, raw)
    s = {**DEFAULTS, **(raw or {})}
    # Exactly one "Default backup": always on, always receives the every-N-hours and nightly backups
    if s["locations"] and not any(l.get("isDefault") for l in s["locations"]):
        first = s["locations"][0]
        first["isDefault"] = True
        if first.get("name") == "Local disk":
            first["name"] = "Default backup"
        raw = None   # save the change below
    for l in s["locations"]:
        if l.get("isDefault"):
            l["enabled"] = True
            l["use"] = {**l.get("use", {}), "quick": True, "nightly": True}
    if not raw:
        save_json(SETTINGS, s)   # first run (or converted): write it so the admin page shows it
    return s


def env_file():
    out = {}
    for line in (INFRA / ".env").read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            out[k.strip()] = v.strip().strip('"').strip("'")
    return out


class Log:
    def __init__(self):
        LOGS.mkdir(exist_ok=True)
        self.path = LOGS / f"{dt.date.today()}.log"
        self.lines = []

    def __call__(self, msg):
        line = f"{dt.datetime.now():%Y-%m-%d %H:%M:%S} {msg}"
        print(line)
        self.lines.append(line)
        with self.path.open("a") as f:
            f.write(line + "\n")


def run(cmd, log, env=None, stdout=None, check=True):
    log("$ " + " ".join(cmd))
    r = subprocess.run(cmd, cwd=INFRA, env=env, stdout=stdout or subprocess.PIPE, stderr=subprocess.PIPE)
    out = r.stdout.decode(errors="replace") if stdout is None and r.stdout else ""
    err = r.stderr.decode(errors="replace") if r.stderr else ""
    if out.strip():
        log(out.strip()[-1500:])
    if err.strip():
        log(err.strip()[-1500:])
    if check and r.returncode != 0:
        raise RuntimeError((err.strip().splitlines() or [f"exit code {r.returncode}"])[-1][:300])
    return out


def due(s, status, now):
    """Returns (reason, kind, requestedBy) or None. reason: scheduled | nightly | manual; kind: quick | full."""
    req = load_json(RUN_NOW, None)
    if req:
        RUN_NOW.unlink(missing_ok=True)
        return ("manual", "full" if req.get("kind") == "full" else "quick", req.get("requestedBy", "admin page"))
    history = status.get("history", [])
    # After a failure, wait 30 minutes before trying again (no pause/alert storm every 5 minutes)
    if history and not history[0]["ok"] and now - dt.datetime.fromisoformat(history[0]["startedAt"]) < dt.timedelta(minutes=30):
        return None
    sch = s["schedule"]
    h, m = map(int, sch["nightlyAt"].split(":"))
    nightly = now.replace(hour=h, minute=m, second=0, microsecond=0)
    last_nightly = next((x for x in history if x["ok"] and x["reason"] == "nightly"), None)
    if nightly <= now < nightly + dt.timedelta(hours=NIGHTLY_WINDOW_HOURS):
        if not last_nightly or dt.datetime.fromisoformat(last_nightly["startedAt"]) < nightly:
            return ("nightly", "full" if sch["nightlyPause"] else "quick", "schedule")
    last_ok = next((x for x in history if x["ok"]), None)
    if not last_ok or now - dt.datetime.fromisoformat(last_ok["startedAt"]) >= dt.timedelta(hours=sch["intervalHours"], minutes=-5):
        return ("scheduled", "quick", "schedule")
    return None


def prepare(s, kind, staging, log):
    """Copies everything into the staging folder. A full backup pauses Stalwart + Keycloak only for the volume copies."""
    proj = s["composeProject"]
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)
    # Databases: dumped live (Postgres gives a consistent copy without stopping anything).
    # Uncompressed (-Z 0): much faster, and restic compresses and de-duplicates it better.
    for db in ("stalwart", "keycloak"):
        with (staging / f"{db}-db.dump").open("wb") as f:
            run(["docker", "compose", "exec", "-T", "postgres", "pg_dump", "-U", "stalwart", "-d", db, "-Fc", "-Z", "0"], log, stdout=f)
    paused = False
    try:
        if kind == "full":
            run(["docker", "compose", "stop", "stalwart", "keycloak"], log)
            paused = True
        for vol, name in (("stalwart-data", "stalwart-data"), ("stalwart-etc", "stalwart-etc"), ("admin-audit", "admin-api-data")):
            run(["docker", "run", "--rm", "-v", f"{proj}_{vol}:/data:ro", "-v", f"{staging}:/backup", "alpine",
                 "tar", "czf", f"/backup/{name}.tar.gz", "-C", "/data", "."], log)
    finally:
        if paused:
            run(["docker", "compose", "start", "stalwart", "keycloak"], log, check=False)
            time.sleep(20)
            run(["docker", "compose", "restart", "nginx"], log, check=False)
    if SETTINGS.exists():
        shutil.copy(SETTINGS, staging / "backup-settings.json")   # restore brings the schedule back too


def to_location(loc, reason, kind, staging, env, log):
    """One backup set: create it if new, add this backup, apply its Saved backups limit."""
    repo = os.path.expanduser(loc["path"])
    res = {"locationId": loc["id"], "name": loc["name"], "path": loc["path"], "ok": False}
    try:
        if not Path(repo).parent.exists():
            raise RuntimeError(f"Folder {Path(repo).parent} does not exist (disk not mounted?)")
        Path(repo).mkdir(exist_ok=True)
        try:
            run(["restic", "-r", repo, "cat", "config"], log, env=env)
        except RuntimeError:
            log(f"no backup set at {repo} yet: creating it")
            run(["restic", "-r", repo, "init"], log, env=env)
        out = run(["restic", "-r", repo, "backup", str(staging), "--tag", reason, "--tag", kind, "--json", "--quiet"], log, env=env)
        summary = next((json.loads(l) for l in out.splitlines() if '"summary"' in l), {})
        res.update(snapshot=summary.get("snapshot_id", "")[:8], bytesAdded=summary.get("data_added", 0))
        # Apply the Saved backups limit: after nightly/full backups, or, for a location that
        # never receives nightly backups, at most once a day (so it doesn't grow forever).
        try:
            cleaned = json.loads(CLEANUP.read_text()) if CLEANUP.exists() else {}
        except Exception:
            cleaned = {}
        last = cleaned.get(loc["id"])
        daily_due = not loc["use"].get("nightly") and (
            not last or dt.datetime.now() - dt.datetime.fromisoformat(last) > dt.timedelta(hours=20))
        if reason == "nightly" or kind == "full" or daily_due:
            k = loc["keep"]
            args = ["restic", "-r", repo, "forget", "--prune"]
            for flag, key in (("--keep-last", "interval"), ("--keep-daily", "daily"), ("--keep-weekly", "weekly"),
                              ("--keep-monthly", "monthly"), ("--keep-yearly", "yearly")):
                if k.get(key):
                    args += [flag, str(k[key])]
            run(args, log, env=env)
            cleaned[loc["id"]] = dt.datetime.now().isoformat(timespec="seconds")
            CLEANUP.write_text(json.dumps(cleaned, indent=2))
            try:
                res["repoSize"] = json.loads(run(["restic", "-r", repo, "stats", "--mode", "raw-data", "--json"], log, env=env)).get("total_size", 0)
                res["snapshotCount"] = len(json.loads(run(["restic", "-r", repo, "snapshots", "--json"], log, env=env)))
            except Exception:
                pass
        res["ok"] = True
    except Exception as e:
        res["error"] = str(e)[:300]
        log(f"!!! {loc['name']}: {e}")
    return res


def check_locations(s):
    """Can each location's folder be used? Quick (no restic): the folder (or the folder it will be
    created in) must exist and be writable. Runs on every start and right after settings are saved."""
    out = {}
    for loc in s["locations"]:
        repo = Path(os.path.expanduser(loc["path"]))
        r = {"path": loc["path"], "ok": False}
        try:
            target = repo if repo.exists() else repo.parent
            if not target.is_dir():
                raise FileNotFoundError
            probe = target / f".write-test-{uuid.uuid4().hex[:8]}"
            probe.write_text("ok")
            probe.unlink()
            r["ok"] = True
        except FileNotFoundError:
            r["error"] = "Folder not found (wrong path, or the disk is not mounted)"
        except PermissionError:
            r["error"] = "Can't write to this folder (permissions)"
        except OSError as e:
            r["error"] = f"Can't use this folder: {e.strerror or e}"
        out[loc["id"]] = r
    data = {"checkedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="milliseconds"), "locations": out}
    tmp = BASE / f".check-{os.getpid()}.tmp"
    tmp.write_text(json.dumps(data, indent=2))
    os.chmod(tmp, 0o664)
    tmp.replace(CHECK)


def main():
    BASE.mkdir(exist_ok=True)
    s = settings()
    try:
        check_locations(s)
    except Exception as e:
        print(f"folder check failed: {e}", file=sys.stderr)
    if "--check" in sys.argv:   # started by office-mail-backup-check.path right after settings were saved
        return
    lock = open(BASE / ".lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return  # a backup is already running
    s = settings()
    status = load_json(STATUS, {"history": []})
    now = dt.datetime.now()
    decision = due(s, status, now)
    if not decision:
        return
    reason, kind, by = decision
    log = Log()
    t = TYPE_OF[reason]
    targets = [l for l in s["locations"] if l.get("enabled") and l.get("use", {}).get(t)]
    entry = {"id": uuid.uuid4().hex[:12], "reason": reason, "kind": kind, "requestedBy": by,
             "intervalHours": s["schedule"]["intervalHours"],   # history keeps the interval it ran with
             "startedAt": now.isoformat(timespec="seconds"), "ok": False, "results": []}
    status["running"] = entry
    save_json(STATUS, status)
    log(f"=== backup start: {reason} / {kind} -> {', '.join(l['name'] for l in targets) or 'no location'}")
    staging = Path.home() / "backups" / "staging"
    try:
        if not targets:
            raise RuntimeError(f"No location is switched on for {t} backups")
        env = {**os.environ, "RESTIC_PASSWORD": env_file().get("RESTIC_PASSWORD", "")}
        if not env["RESTIC_PASSWORD"]:
            raise RuntimeError("RESTIC_PASSWORD is missing in infra/.env")
        prepare(s, kind, staging, log)
        entry["results"] = [to_location(l, reason, kind, staging, env, log) for l in targets]
        failed = [r for r in entry["results"] if not r["ok"]]
        entry["ok"] = not failed
        if failed:
            entry["error"] = "; ".join(f"{r['name']}: {r.get('error')}" for r in failed)
        log("=== backup " + ("OK" if entry["ok"] else "FAILED: " + entry["error"]))
    except Exception as e:
        entry["error"] = str(e)[:300]
        log(f"=== backup FAILED: {e}")
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    entry["endedAt"] = dt.datetime.now().isoformat(timespec="seconds")
    entry["log"] = log.lines[-150:]
    status = load_json(STATUS, {"history": []})
    status["running"] = None
    status["history"] = ([entry] + status.get("history", []))[:100]
    save_json(STATUS, status)
    for old in sorted(LOGS.glob("*.log"))[:-30]:   # keep 30 days of logs
        old.unlink(missing_ok=True)


if __name__ == "__main__":
    sys.exit(main())
