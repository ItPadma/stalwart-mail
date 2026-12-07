#!/usr/bin/env python3
"""
Office mail: automatic backups.

Started every 5 minutes by a systemd timer (office-mail-backup.timer). Each time it decides
whether a backup is due, using settings.json (edited in Admin > Backups):
  - "Back up now" / "Full backup" asked in the admin page -> run it (type: manual)
  - nightly time reached and no nightly backup today         -> nightly (with a short pause if switched on)
  - last successful backup older than the interval            -> quick (no pause)
  - weekly / monthly / yearly day and time reached               -> its own run (own time, own pause)
Each LOCATION receives only the types ticked for it (quick / nightly / weekly / monthly / yearly / manual) and has its own
"Saved backups limit". Results go to status.json (admin page + notifications) and logs/YYYY-MM-DD.log.

What is saved: the Postgres databases (Stalwart, Keycloak, archive index), the Stalwart data and config volumes,
the admin-api volume (audit log, sender rules, quarantine) and these backup settings. Encrypted by
restic with RESTIC_PASSWORD from infra/.env.
"""
import calendar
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
KEPT = BASE / "kept.json"                       # which backups the limit keeps, and as what (History labels)
CLEANUP = BASE / "cleanup.json"                 # when each location last applied its Saved backups limit
ARCHIVE_RUNNING = BASE / "archive-running.json" # written every 30 s by the mail archive (admin-api) while it works
BACKUP_WAITING = BASE / "backup-waiting.json"   # "a backup is due": the archive pauses, then this backup runs

DEFAULT_KEEP = {"interval": 6, "daily": 7, "weekly": 4, "monthly": 12, "yearly": 0}
DEFAULTS = {
    # weeklyDay 1-7 (Mon-Sun), monthlyDay first|last, yearlyDay jan1|dec31: which day's daily backup is
    # kept as the weekly / monthly / yearly one (Saved backups limit)
    "schedule": {"intervalHours": 4, "nightlyAt": "02:00", "nightlyPause": True,
                 "weeklyDay": 7, "weeklyAt": "03:00", "weeklyPause": True,
                 "monthlyDay": "last", "monthlyAt": "03:30", "monthlyPause": True,
                 "yearlyDay": "dec31", "yearlyAt": "04:00", "yearlyPause": True},
    "locations": [{
        "id": "local", "name": "Default backup", "isDefault": True,
        "path": str(Path.home() / "backups" / "restic-repo"), "enabled": True,
        "use": {"quick": True, "nightly": True, "weekly": True, "monthly": True, "yearly": True, "manual": True},
        "keep": DEFAULT_KEEP,
    }],
    "notify": {"report": True, "alert": True},
    "composeProject": "infra",
}
NIGHTLY_WINDOW_HOURS = 4   # a missed nightly backup is only made up within 4 h (never in office hours)
TYPE_OF = {"scheduled": "quick", "nightly": "nightly", "weekly": "weekly", "monthly": "monthly", "yearly": "yearly", "manual": "manual"}
LONG_TERM = ("weekly", "monthly", "yearly")
ORDER = ["yearly", "monthly", "weekly", "nightly", "scheduled", "manual"]   # which plan leads when two are due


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
    s["schedule"] = {**DEFAULTS["schedule"], **s.get("schedule", {})}   # settings saved before a new option existed
    # Exactly one "Default backup": always on, always receives the every-N-hours and nightly backups
    if s["locations"] and not any(l.get("isDefault") for l in s["locations"]):
        first = s["locations"][0]
        first["isDefault"] = True
        if first.get("name") == "Local disk":
            first["name"] = "Default backup"
        raw = None   # save the change below
    for l in s["locations"]:
        use = l.setdefault("use", {})
        for t in LONG_TERM:                 # locations saved before weekly/monthly/yearly runs existed
            use.setdefault(t, bool(use.get("nightly")))
        if l.get("isDefault"):
            l["enabled"] = True
            l["use"] = {**use, "quick": True, "nightly": True, "weekly": True, "monthly": True, "yearly": True}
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


def periodic_slot(sch, now):
    """Start of the current periodic slot: midnight + a whole number of intervals."""
    step = int(sch["intervalHours"])
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    return midnight + dt.timedelta(hours=(now.hour // step) * step)


def is_day(t, sch, d):
    """Is d the chosen day for the weekly / monthly / yearly backup?"""
    if t == "weekly":
        return d.isoweekday() == int(sch["weeklyDay"])
    if t == "monthly":
        return d.day == (1 if sch["monthlyDay"] == "first" else calendar.monthrange(d.year, d.month)[1])
    return (d.month, d.day) == ((1, 1) if sch["yearlyDay"] == "jan1" else (12, 31))


def archive_running():
    """The mail archive is moving mail right now (its heartbeat file is less than 3 minutes old)."""
    try:
        return time.time() - ARCHIVE_RUNNING.stat().st_mtime < 180
    except FileNotFoundError:
        return False


def due(s, status, now, consume=True):
    """Returns (reason, kind, requestedBy, covers) or None. covers = every plan this one backup counts for.
    reason: scheduled | nightly (= Daily) | weekly | monthly | yearly | manual; kind: quick | full (mail paused).
    consume=False only looks (a "Back up now" request stays for the next try)."""
    req = load_json(RUN_NOW, None)
    if req:
        if consume:
            RUN_NOW.unlink(missing_ok=True)
        return ("manual", "full" if req.get("kind") == "full" else "quick", req.get("requestedBy", "admin page"), ["manual"])
    history = status.get("history", [])
    # After a failure, wait 30 minutes before trying again (no pause/alert storm every 5 minutes)
    if history and not history[0]["ok"] and now - dt.datetime.fromisoformat(history[0]["startedAt"]) < dt.timedelta(minutes=30):
        return None
    sch = s["schedule"]
    covers = lambda x: x.get("covers") or [x["reason"]]       # runs from before "covers" existed
    done = lambda t, at: any(x["ok"] and t in covers(x) and dt.datetime.fromisoformat(x["startedAt"]) >= at for x in history)
    window = dt.timedelta(hours=NIGHTLY_WINDOW_HOURS)

    # Every plan that is due now, with the time it was planned for
    plans = []
    for t in ("yearly", "monthly", "weekly"):
        h, m = map(int, sch[f"{t}At"].split(":"))
        at = now.replace(hour=h, minute=m, second=0, microsecond=0)
        if at <= now < at + window and is_day(t, sch, at.date()) and not done(t, at):
            plans.append((t, at, sch[f"{t}Pause"]))
    h, m = map(int, sch["nightlyAt"].split(":"))
    at = now.replace(hour=h, minute=m, second=0, microsecond=0)
    if at <= now < at + window and not done("nightly", at):
        plans.append(("nightly", at, sch["nightlyPause"]))
    # Periodic: fixed clock times from midnight (every 4 h = 00:00, 04:00, 08:00 ...); a manual
    # backup never counts for it (Back up now doesn't shift the schedule)
    slot = periodic_slot(sch, now)
    if not done("scheduled", slot):
        plans.append(("scheduled", slot, False))
    if not plans:
        return None

    # The biggest one runs first (yearly > monthly > weekly > daily > periodic). Plans set for EXACTLY
    # the same time are one backup that counts for all of them; 03:00 and 03:30 are two backups.
    plans.sort(key=lambda p: ORDER.index(p[0]))
    reason, at, _ = plans[0]
    same = [p for p in plans if p[1] == at]
    kind = "full" if any(p[2] for p in same) else "quick"   # mail pauses if any of them asks for it
    return (reason, kind, "schedule", [p[0] for p in same])


def prepare(s, kind, staging, log):
    """Copies everything into the staging folder. A full backup pauses Stalwart + Keycloak only for the volume copies."""
    proj = s["composeProject"]
    if staging.exists():
        shutil.rmtree(staging)
    staging.mkdir(parents=True)
    # Databases: dumped live (Postgres gives a consistent copy without stopping anything).
    # Uncompressed (-Z 0): much faster, and restic compresses and de-duplicates it better.
    for db in ("stalwart", "keycloak", "mail_archive"):   # mail_archive = the archive's search index (Admin > Archive)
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


def choose_kept(snaps, keep, sched, nightly_only, today=None):
    """The Saved backups limit. Returns {snapshot id: [roles]}, roles = latest | daily | weekly | monthly | yearly.
      - Periodic (latest N): the newest N backups of any type
      - Daily: the daily backup of each of the last N days
      - Weekly / Monthly / Yearly: the weekly / monthly / yearly backup of each of the last N periods.
        Missing (failed, server off)? The daily backup of the chosen day instead, else the last one before
        it in the same period, else the first one after it. A period whose day hasn't come yet is skipped.
      A location that gets no daily backups uses all its backups. The newest backup is always kept."""
    today = today or dt.date.today()
    snaps = sorted(snaps, key=lambda x: x["time"], reverse=True)
    roles = {}
    tags = lambda x: x.get("tags") or []

    def add(x, role):
        roles.setdefault(x["id"], [])
        if role not in roles[x["id"]]:
            roles[x["id"]].append(role)

    for x in snaps[:max(1, keep.get("interval", 0))]:
        add(x, "latest")
    pool = [x for x in snaps if "nightly" in tags(x)] if nightly_only else snaps
    day = lambda x: dt.date.fromisoformat(x["time"][:10])   # restic writes local time: [:10] = the local day

    left, last = keep.get("daily", 0), None
    for x in pool:
        if left <= 0:
            break
        if day(x) != last:
            add(x, "daily")
            last, left = day(x), left - 1

    def target(rule, d):
        if rule == "weekly":
            return d + dt.timedelta(days=int(sched.get("weeklyDay", 7)) - d.isoweekday())
        if rule == "monthly":
            if sched.get("monthlyDay", "last") == "first":
                return d.replace(day=1)
            return d.replace(day=calendar.monthrange(d.year, d.month)[1])
        return d.replace(month=1, day=1) if sched.get("yearlyDay", "dec31") == "jan1" else d.replace(month=12, day=31)

    def key(rule, d):
        if rule == "weekly":
            y, w, _ = d.isocalendar()
            return (y, w)
        return (d.year, d.month) if rule == "monthly" else d.year

    for rule in LONG_TERM:
        own = [x for x in snaps if rule in tags(x)]      # the weekly / monthly / yearly runs
        periods = {}
        for x in own + pool:
            periods.setdefault(key(rule, day(x)), {"own": [], "pool": []})
        for x in own:
            periods[key(rule, day(x))]["own"].append(x)
        for x in pool:
            periods[key(rule, day(x))]["pool"].append(x)
        left = keep.get(rule, 0)
        for k in sorted(periods, reverse=True):
            if left <= 0:
                break
            g = periods[k]
            if g["own"]:
                pick = g["own"][0]                      # its own run (newest if several)
            else:
                group = g["pool"]
                if not group:
                    continue
                t = target(rule, day(group[0]))
                on = [x for x in group if day(x) == t]
                before = [x for x in group if day(x) < t]
                after = [x for x in group if day(x) > t]
                if on:
                    pick = on[0]
                elif t > today:
                    continue                            # the chosen day is still to come
                elif before:
                    pick = before[0]
                else:
                    pick = after[-1]
            add(pick, rule)
            left -= 1
    return roles


def apply_limit(repo, loc, sched, env, log):
    """Delete the backups the Saved backups limit doesn't keep, free the space, remember what is kept as what."""
    snaps = json.loads(run(["restic", "-r", repo, "snapshots", "--json"], log, env=env) or "[]")
    roles = choose_kept(snaps, loc["keep"], sched, nightly_only=bool(loc.get("use", {}).get("nightly")))
    drop = [x["id"] for x in snaps if x["id"] not in roles]
    log(f"saved backups limit: keep {len(roles)}, delete {len(drop)}")
    for i in range(0, len(drop), 100):   # in batches (command-line length)
        run(["restic", "-r", repo, "forget", *drop[i:i + 100]], log, env=env)
    if drop:
        run(["restic", "-r", repo, "prune"], log, env=env)
    kept = load_json(KEPT, {})
    kept[loc["id"]] = {"at": dt.datetime.now().isoformat(timespec="seconds"),
                       "snapshots": {i[:8]: r for i, r in roles.items()}}
    save_json(KEPT, kept)


def to_location(loc, reasons, kind, staging, env, log, sched):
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
        tags = [x for r in reasons for x in ("--tag", r)]
        out = run(["restic", "-r", repo, "backup", str(staging), *tags, "--tag", kind, "--json", "--quiet"], log, env=env)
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
        if any(r in ("nightly", *LONG_TERM) for r in reasons) or kind == "full" or daily_due:
            apply_limit(repo, loc, sched, env, log)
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
    if not due(s, status, now, consume=False):
        return
    # Never at the same time as the mail archive: leave a note so it pauses, and start at the next check (<= 5 min)
    if archive_running():
        BACKUP_WAITING.write_text(json.dumps({"since": now.isoformat(timespec="seconds")}))
        os.chmod(BACKUP_WAITING, 0o664)
        return
    decision = due(s, status, now)
    BACKUP_WAITING.unlink(missing_ok=True)
    if not decision:
        return
    reason, kind, by, covers = decision
    log = Log()
    types = [TYPE_OF[c] for c in covers]
    t = TYPE_OF[reason]
    # Every location that receives at least one of the plans this backup counts for
    targets = [l for l in s["locations"] if l.get("enabled") and any(l.get("use", {}).get(x) for x in types)]
    entry = {"id": uuid.uuid4().hex[:12], "reason": reason, "kind": kind, "requestedBy": by, "covers": covers,
             "intervalHours": s["schedule"]["intervalHours"],   # history keeps the interval it ran with
             "startedAt": now.isoformat(timespec="seconds"), "ok": False, "results": []}
    status["running"] = entry
    save_json(STATUS, status)
    log(f"=== backup start: {' + '.join(covers)} / {kind} -> {', '.join(l['name'] for l in targets) or 'no location'}")
    staging = Path.home() / "backups" / "staging"
    try:
        if not targets:
            raise RuntimeError(f"No location is switched on for {t} backups")
        env = {**os.environ, "RESTIC_PASSWORD": env_file().get("RESTIC_PASSWORD", "")}
        if not env["RESTIC_PASSWORD"]:
            raise RuntimeError("RESTIC_PASSWORD is missing in infra/.env")
        prepare(s, kind, staging, log)
        # each location's backup is tagged with the plans it receives (a daily-only location gets only "nightly")
        entry["results"] = [to_location(l, [c for c in covers if l["use"].get(TYPE_OF[c])], kind, staging, env, log, s["schedule"])
                            for l in targets]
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
