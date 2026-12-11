#!/usr/bin/env python3
"""
Office mail – Stalwart settings through its management API (JMAP, urn:stalwart:jmap).
Standard library only. Used by setup.sh; can also be run by hand.

  export    laptop: save the tested settings to setup/export/stalwart/*.json
  bootstrap server, first start: answer the setup wizard (hostname, domain, PostgreSQL)
  apply     server: make the server's settings match the export (only what differs)
  tls       server: Let's Encrypt for mx.<domain> through Cloudflare (DNS-01), DKIM records to Cloudflare
  apikey    server: create the admin-api key and print it
  allow-docker  never block Docker's own addresses (host scripts, Nginx); unblocks them if blocked
  calendar  invitations answered on mail.<domain>/calendar/rsvp, invitations into the calendar, Stalwart's own reminder emails off
  show      print one type, e.g.  show Jmap   (for checking and troubleshooting)

Login: --token (API key, Bearer) or --user/--password (the recovery admin, Basic).
"""
import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

USING = ["urn:ietf:params:jmap:core", "urn:stalwart:jmap"]
# Never send local API calls through an HTTP proxy from the environment (WSL/Docker Desktop often set one)
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))

# What we copy from the laptop, in the order it is applied. "S" = singleton, "O" = list of objects.
# Order matters: OAuth clients and the web-app client id before the directory switch (Setup Guide Part 11).
TYPES = [
    ("S", "Jmap"), ("S", "Email"), ("S", "MtaStageData"), ("S", "MtaInboundSession"),
    ("S", "DataRetention"), ("S", "ReportSettings"), ("S", "DmarcReportSettings"),
    ("S", "TlsReportSettings"), ("S", "DkimReportSettings"), ("S", "SpfReportSettings"),
    ("O", "Tracer"), ("O", "DnsResolver"), ("O", "SieveSystemScript"),
    ("O", "SpamFileExtension"), ("O", "MtaHook"), ("O", "MtaOutboundThrottle"),
    ("O", "Account"), ("O", "OAuthClient"), ("O", "Application"), ("O", "Directory"),
    ("S", "Authentication"),
]
# Also exported (read only), to learn shapes: DataStore (bootstrap), ApiKey (permissions of the admin-api key)
SHAPES = ["DataStore", "ApiKey", "Domain", "AcmeProvider", "DnsServer"]
NATURAL_KEYS = ["clientId", "extension", "name", "description", "url"]
SERVER_SET = {"id", "createdAt", "updatedAt", "accountKey", "accountUri", "dnsZoneFile", "lastUsed", "secretHash",
              "webPushKey"}   # webPushKey: each server makes its own
# Laptop .env values that must never travel: replaced by a placeholder on export, by the server's value on apply.
SECRET_NAMES = ["MTA_HOOK_SECRET", "POSTGRES_PASSWORD", "STALWART_API_KEY", "STALWART_RECOVERY_PASSWORD",
                "KC_ADMIN_CLIENT_SECRET", "TELEGRAM_BOT_TOKEN", "RESTIC_PASSWORD"]


def say(msg, kind="  "):
    print(f"{kind} {msg}", flush=True)


class Api:
    def __init__(self, url, token=None, user=None, password=None):
        self.url = url.rstrip("/") + "/jmap/"
        if token:
            self.auth = "Bearer " + token
        elif user:
            self.auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()
        else:
            sys.exit("No login: give --token or --user/--password")

    def call(self, calls, retries=5):
        body = json.dumps({"using": USING, "methodCalls": calls}).encode()
        for attempt in range(retries):
            try:
                req = urllib.request.Request(self.url, body, {"Authorization": self.auth, "Content-Type": "application/json"})
                with OPENER.open(req, timeout=60) as r:
                    return json.load(r)["methodResponses"]
            except urllib.error.HTTPError as e:
                text = e.read().decode(errors="replace")[:400]
                if e.code in (401, 403):
                    sys.exit(f"FIX  Stalwart refused the login ({e.code}). Recovery admin on? Right password/key?\n     {text}")
                if attempt == retries - 1:
                    sys.exit(f"FIX  Stalwart answered {e.code}: {text}")
            except (urllib.error.URLError, ConnectionError, TimeoutError, OSError) as e:
                last = e
                if attempt == retries - 1:
                    sys.exit(f"FIX  cannot reach Stalwart at {self.url}: {e}")
            time.sleep(3)

    def one(self, method, args):
        name, res, _ = self.call([[method, args, "c"]])[0]
        if name == "error":
            return None, res
        return res, None

    def get(self, typ, singleton=False):
        res, err = self.one(f"x:{typ}/get", {"ids": ["singleton"] if singleton else None})
        if err:
            return None, err
        return res.get("list", []), None

    def set(self, typ, args):
        res, err = self.one(f"x:{typ}/set", args)
        if err:
            return None, err
        return res, None


def norm(v):
    return json.dumps(v, sort_keys=True)


def walk_str(obj, fn):
    """Apply fn to every string, including dict keys (JMAP sets are {"value": true})."""
    if isinstance(obj, dict):
        return {(fn(k) if isinstance(k, str) else k): walk_str(v, fn) for k, v in obj.items()}
    if isinstance(obj, list):
        return [walk_str(v, fn) for v in obj]
    if isinstance(obj, str):
        return fn(obj)
    return obj


def natural_key(obj):
    for k in NATURAL_KEYS:
        if isinstance(obj.get(k), str) and obj[k]:
            return f"{k}={obj[k].lower()}"
    if isinstance(obj.get("@type"), str):      # e.g. one log Tracer: matched by its kind
        return f"@type={obj['@type']}"
    return None


def read_env(path):
    out = {}
    try:
        for line in Path(path).read_text().splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


# ---------------------------------------------------------------- export (laptop)
def cmd_export(a):
    api = Api(a.url, a.token, a.user, a.password)
    env = read_env(a.env)
    secrets = {env[n]: f"__{n}__" for n in SECRET_NAMES if env.get(n) and len(env[n]) >= 6}
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    seen = set()
    for kind, typ in TYPES + [("S" if t in ("DataStore",) else "O", t) for t in SHAPES]:
        if typ in seen or typ == "Account":
            continue
        seen.add(typ)
        args = {"ids": ["singleton"] if kind == "S" else None}
        res, err = api.one(f"x:{typ}/get", {**args, "includeSecrets": True})
        if err:
            res, err = api.one(f"x:{typ}/get", args)
        if err:
            say(f"{typ}: not available on this version ({err.get('type')}) – skipped", "NOTE")
            continue
        items = res.get("list", [])
        items = walk_str(items, lambda s: secrets.get(s, s))
        left = [s for s in secrets if s in json.dumps(items)]
        (out / f"{typ}.json").write_text(json.dumps({"kind": kind, "type": typ, "list": items}, indent=2))
        say(f"{typ}: {len(items)} item(s)" + (" (secret left!)" if left else ""), "OK  ")
    res, err = api.one("x:Account/get", {"ids": None})
    if not err:
        admins = [x for x in res.get("list", []) if str(x.get("name", "")).split("@")[0] == "admin"]
        admins = [{k: v for k, v in x.items() if "secret" not in k.lower() and "password" not in k.lower()} for x in admins]
        admins = walk_str(admins, lambda s: secrets.get(s, s))
        (out / "Account.json").write_text(json.dumps({"kind": "O", "type": "Account", "list": admins}, indent=2))
        say(f"Account: {len(admins)} admin account(s) (no passwords)", "OK  ")
    (out / "README.txt").write_text("Exported from the laptop Stalwart. Laptop secrets are replaced by __NAME__ placeholders.\n")


# ---------------------------------------------------------------- bootstrap (server, first start)
def cmd_bootstrap(a):
    api = Api(a.url, user=a.user, password=a.password)
    shape = {}
    p = Path(a.export) / "DataStore.json"
    if p.exists():
        lst = json.loads(p.read_text())["list"]
        shape = lst[0] if lst else {}
    store = {k: v for k, v in shape.items() if k not in SERVER_SET} or {"@type": "PostgreSql"}
    store.update({"host": "postgres", "port": 5432, "database": "stalwart", "authUsername": "stalwart"})
    # Secrets are SecretKey objects: {"@type": "Value", "secret": "..."} (whatever the export showed)
    store["authSecret"] = {"@type": "Value", "secret": a.pg_password}
    upd = {
        "defaultHostname": a.hostname, "defaultDomain": a.domain,
        "requestTlsCertificate": False, "generateDkimKeys": True,
        "dataStore": store, "dnsServer": {"@type": "Manual"},
        "tracer": {"@type": "Log", "path": "/var/lib/stalwart/logs/"},
    }
    # Optional fields this version refuses are left out by push(); the required ones are never refused silently
    ok, info = push(api, "Bootstrap", {"update": {"singleton": upd}}, keep=("defaultHostname", "defaultDomain", "dataStore"))
    if ok and isinstance(info, dict) and info.get("skipped"):
        say(f"left at their defaults (not on this version): {', '.join(info['skipped'])}", "NOTE")
    if not ok:
        problem = info
        say(f"bootstrap refused: {json.dumps(problem)[:600]}", "FIX ")
        say("Fallback: finish the wizard by hand (Go-Live Guide Step 11), then run the next stage.", "    ")
        sys.exit(1)
    say(f"wizard answered: hostname {a.hostname}, domain {a.domain}, PostgreSQL", "OK  ")


# ---------------------------------------------------------------- apply (server)
def transform(obj, typ, domain, env):
    def general(s):
        s = s.replace("http://localhost:5173", f"https://mail.{domain}")
        for n in SECRET_NAMES:
            if s == f"__{n}__":
                return env.get(n, s)
        return s.replace("company.test", domain)
    if typ == "OAuthClient" and str(obj.get("clientId")) == "stalwart-webui":
        obj = walk_str(obj, lambda s: s.replace("https://mail.company.test", f"https://mx.{domain}"))
    obj = walk_str(obj, general)
    # The live server has real certificates: never allow invalid ones.
    def no_invalid(o):
        if isinstance(o, dict):
            return {k: (False if ("invalid" in k.lower() and isinstance(v, bool)) else no_invalid(v)) for k, v in o.items()}
        if isinstance(o, list):
            return [no_invalid(v) for v in o]
        return o
    return no_invalid(obj)


def remap_ids(obj, idmap):
    """Laptop ids → server ids, in properties named ...Id / ...Ids."""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k.endswith("Id") and isinstance(v, str) and v in idmap:
                out[k] = idmap[v]
            elif k.endswith("Ids") and isinstance(v, dict):
                out[k] = {idmap.get(i, i): b for i, b in v.items()}
            else:
                out[k] = remap_ids(v, idmap)
        return out
    if isinstance(obj, list):
        return [remap_ids(v, idmap) for v in obj]
    return obj


def push(api, typ, args, keep=()):
    """set; when the server refuses some properties (read-only or unknown on this version), retry without them
    (up to 5 times) and report them as skipped. Properties in `keep` are never dropped: refusing one is a failure."""
    skipped = []
    for _ in range(6):
        res, err = api.set(typ, args)
        if err:
            return False, err
        bad = (res.get("notUpdated") or {}) | (res.get("notCreated") or {})
        if not bad:
            return True, ({"skipped": skipped, **res} if skipped else res)
        progress = False
        for oid, e in bad.items():
            props = [p.split("/")[0] for p in (e.get("properties") or [])]
            if not props or any(p in keep for p in props):
                return False, bad
            for section in ("update", "create"):
                if oid in args.get(section, {}):
                    for p in props:
                        if p in args[section][oid]:
                            args[section][oid].pop(p)
                            skipped.append(p)
                            progress = True
        if not progress:
            return False, bad
    return False, bad


def cmd_apply(a):
    api = Api(a.url, a.token, a.user, a.password)
    env = read_env(a.env)
    exp = Path(a.export)
    idmap, problems = {}, 0
    only = set(a.only.split(",")) if a.only else None
    for kind, typ in TYPES:
        if only and typ not in only:
            continue
        f = exp / f"{typ}.json"
        if not f.exists():
            continue
        wanted = [transform(o, typ, a.domain, env) for o in json.loads(f.read_text())["list"]]
        have, err = api.get(typ, singleton=(kind == "S"))
        if err:
            say(f"{typ}: not on this server ({err.get('type')})", "NOTE")
            continue
        if kind == "S":
            w = remap_ids(wanted[0], idmap) if wanted else {}
            h = have[0] if have else {}
            diff = {k: v for k, v in w.items() if k not in SERVER_SET and norm(v) != norm(h.get(k))}
            if not diff:
                say(f"{typ}: already the same", "OK  ")
                continue
            if a.dry_run:
                say(f"{typ}: would change {', '.join(diff)}", "PLAN")
                continue
            ok, info = push(api, typ, {"update": {"singleton": diff}})
            say(f"{typ}: changed {', '.join(diff)}" + (f" (server kept: {info['skipped']})" if ok and isinstance(info, dict) and info.get("skipped") else "")
                if ok else f"{typ}: refused {json.dumps(info)[:500]}", "OK  " if ok else "FIX ")
            problems += 0 if ok else 1
            continue
        by_key = {natural_key(o): o for o in have if natural_key(o)}
        made = changed = same = 0
        for w in wanted:
            key = natural_key(w)
            w = remap_ids(w, idmap)
            laptop_id = w.get("id")
            body = {k: v for k, v in w.items() if k not in SERVER_SET}
            h = by_key.get(key)
            if h:
                if laptop_id:
                    idmap[laptop_id] = h["id"]
                diff = {k: v for k, v in body.items() if norm(v) != norm(h.get(k))}
                if not diff:
                    same += 1
                    continue
                if a.dry_run:
                    say(f"{typ} {key}: would change {', '.join(diff)}", "PLAN")
                    continue
                wanted_keys = list(diff)
                ok, info = push(api, typ, {"update": {h["id"]: diff}})
                skipped = (info.get("skipped") or []) if ok and isinstance(info, dict) else []
                if ok and set(wanted_keys) <= set(skipped):
                    same += 1      # only read-only fields differ (e.g. set by the server itself): nothing to do
                    continue
                changed += ok
                if ok:
                    done = [k for k in wanted_keys if k not in skipped]
                    say(f"{typ} {key}: changed {', '.join(done)}" + (f" (read-only, left: {', '.join(skipped)})" if skipped else ""), "    ")
            else:
                if a.dry_run:
                    say(f"{typ} {key}: would create", "PLAN")
                    continue
                ok, info = push(api, typ, {"create": {"n1": body}})
                if ok:
                    made += 1
                    new_id = (info.get("created") or {}).get("n1", {}).get("id")
                    if laptop_id and new_id:
                        idmap[laptop_id] = new_id
            if not ok:
                problems += 1
                say(f"{typ} {key}: refused {json.dumps(info)[:500]}", "FIX ")
        say(f"{typ}: {made} created, {changed} changed, {same} already the same", "OK  ")
    if not a.dry_run:
        api.call([["x:Action/set", {"create": {"r": {"@type": "ReloadSettings"}}}, "r"]])
        say("settings reloaded", "OK  ")
    if problems:
        say(f"{problems} item(s) refused: see FIX lines (manual way: Go-Live Guide Step 11/13)", "FIX ")
        sys.exit(1)


# ---------------------------------------------------------------- tls + dkim to Cloudflare (server)
def cmd_tls(a):
    api = Api(a.url, a.token, a.user, a.password)
    token = a.cf_token
    dns, err = api.get("DnsServer")
    if err:
        sys.exit(f"FIX  DnsServer not available: {err}")
    cf = next((d for d in dns if d.get("@type") == "Cloudflare"), None)
    if not cf:
        ok, info = push(api, "DnsServer", {"create": {"d": {"@type": "Cloudflare", "description": "cloudflare",
                                                           "secret": {"@type": "Value", "secret": token}}}})
        if not ok:
            sys.exit(f"FIX  could not add Cloudflare as DNS server: {json.dumps(info)[:500]}")
        cf_id = info["created"]["d"]["id"]
        say("Cloudflare DNS server added", "OK  ")
    else:
        cf_id = cf["id"]
        say("Cloudflare DNS server already there", "OK  ")
    acme, _ = api.get("AcmeProvider")
    le = next((p for p in acme or [] if p.get("description") == "letsencrypt"), None)
    if not le:
        ok, info = push(api, "AcmeProvider", {"create": {"a": {"description": "letsencrypt", "challengeType": "Dns01",
                                                               "contact": {a.email: True}}}})
        if not ok:
            sys.exit(f"FIX  could not add Let's Encrypt: {json.dumps(info)[:500]}")
        le_id = info["created"]["a"]["id"]
        say("Let's Encrypt (DNS-01) added", "OK  ")
    else:
        le_id = le["id"]
        say("Let's Encrypt already there", "OK  ")
    doms, _ = api.get("Domain")
    d = next((x for x in doms or [] if x.get("name") == a.domain), None)
    if not d:
        sys.exit(f"FIX  domain {a.domain} not found in Stalwart (was the bootstrap done?)")
    upd = {
        "certificateManagement": {"@type": "Automatic", "acmeProviderId": le_id, "subjectAlternativeNames": {"mx": True}},
        "dnsManagement": {"@type": "Automatic", "dnsServerId": cf_id, "origin": a.domain,
                          "publishRecords": {"dkim": True}, "allowSubdomainSigning": True},
    }
    ok, info = push(api, "Domain", {"update": {d["id"]: upd}})
    if not ok:
        sys.exit(f"FIX  domain settings refused: {json.dumps(info)[:500]}")
    api.call([["x:Action/set", {"create": {"r": {"@type": "ReloadSettings"}}}, "r"]])
    say(f"{a.domain}: certificate for mx.{a.domain} requested; DKIM records published to Cloudflare by Stalwart", "OK  ")


# ---------------------------------------------------------------- api key (server)
def cmd_apikey(a):
    """API keys belong to an account: the key is made under the admin account, usable only from Docker's
    addresses (admin-api, and the host's own scripts), with the same permissions as the laptop key."""
    api = Api(a.url, user=a.user, password=a.password)
    accounts, err = api.get("Account")
    if err:
        sys.exit(f"FIX  cannot read accounts: {err}")
    admin = next((x for x in accounts if str(x.get("name", "")).split("@")[0] == "admin"), None)
    if not admin:
        sys.exit("FIX  no 'admin' account in Stalwart (stage 'stalwart' apply makes it)")
    acc = admin["id"]
    res, err = api.one("x:ApiKey/get", {"accountId": acc, "ids": None})
    keys = (res or {}).get("list", [])
    old = [k["id"] for k in keys if k.get("description") == "admin-api"]
    if old:
        api.one("x:ApiKey/set", {"accountId": acc, "destroy": old})
    body = {"description": "admin-api", "permissions": {"@type": "Inherit"}, "allowedIps": {n: True for n in a.networks.split(",")}}
    shape = Path(a.export) / "ApiKey.json"
    if shape.exists():
        laptop = json.loads(shape.read_text())["list"]
        if laptop and isinstance(laptop[0].get("permissions"), dict):
            body["permissions"] = laptop[0]["permissions"]
    args = {"accountId": acc, "create": {"k": body}}
    ok, info = push(api, "ApiKey", args, keep=("permissions",))
    if not ok:
        sys.exit(f"FIX  API key refused: {json.dumps(info)[:500]}")
    created = info["created"]["k"]
    secret = next((v for k, v in created.items() if "secret" in k.lower() and isinstance(v, str) and "*" not in v), None)
    if not secret:
        got, _ = api.one("x:ApiKey/get", {"accountId": acc, "ids": [created["id"]], "includeSecrets": True})
        item = ((got or {}).get("list") or [{}])[0]
        secret = next((v for k, v in item.items() if "secret" in k.lower() and isinstance(v, str) and "*" not in v), None)
    if not secret:
        sys.exit("FIX  key made but its secret was not returned: make one by hand (Go-Live Guide Step 11 item 8)")
    print(secret)


def cmd_allow_docker(a):
    """Never block Docker's own addresses: the host's scripts arrive from the Docker gateway, and every web user
    arrives through Nginx's container. Password guessing on the web is stopped by Keycloak; mail apps
    (IMAP/SMTP from outside) keep their real address and are still blocked by Stalwart as before."""
    import ipaddress
    api = Api(a.url, a.token, a.user, a.password)
    nets = [ipaddress.ip_network(n) for n in a.networks.split(",")]
    allowed, err = api.get("AllowedIp")
    if err:
        sys.exit(f"FIX  AllowedIp not available: {err}")
    have = {str(x.get("address")) for x in allowed}
    for n in a.networks.split(","):
        if n in have:
            say(f"{n} already never blocked", "OK  ")
            continue
        ok, info = push(api, "AllowedIp", {"create": {"a": {"address": n, "reason": "Docker (host scripts, Nginx)"}}})
        if not ok:
            ok, info = push(api, "AllowedIp", {"create": {"a": {"address": n}}})
        say(f"{n} added to the never-block list" if ok else f"{n}: refused {json.dumps(info)[:400]}", "OK  " if ok else "FIX ")
    blocked, _ = api.get("BlockedIp")
    gone = []
    for b in blocked or []:
        try:
            ip = ipaddress.ip_network(str(b.get("address")), strict=False)
        except ValueError:
            continue
        if any(ip.subnet_of(n) for n in nets if ip.version == n.version):
            api.set("BlockedIp", {"destroy": [b["id"]]})
            gone.append(str(b.get("address")))
    if gone:
        say(f"unblocked: {', '.join(gone)}", "OK  ")


def cmd_calendar(a):
    """Calendar settings the web app relies on:
      - HTTP RSVP links point to https://mail.<domain>/calendar/rsvp (mx. is for admins only)
      - incoming invitations are put into the calendar (as "no answer yet"), so they can be answered there
      - Stalwart's reminder emails are off: admin-api sends them in our own design"""
    api = Api(a.url, a.token, a.user, a.password)
    url = f"https://mail.{a.domain}/calendar/rsvp" if a.domain != "laptop" else None
    wanted = {
        "CalendarScheduling": {"enable": True, "httpRsvpEnable": True, "autoAddInvitations": True, **({"httpRsvpUrl": url} if url else {})},
        "CalendarAlarm": {"enable": False},  # reminder emails are sent by admin-api in our own design
    }
    bad = 0
    for typ, upd in wanted.items():
        have, err = api.get(typ, singleton=True)
        if err:
            say(f"{typ}: not available on this Stalwart version ({err.get('type')})", "FIX ")
            bad += 1
            continue
        cur = have[0] if have else {}
        diff = {k: v for k, v in upd.items() if cur.get(k) != v}
        if not diff:
            say(f"{typ}: already set", "OK  ")
            continue
        ok, info = push(api, typ, {"update": {"singleton": diff}}, keep=tuple(k for k in diff if k != "httpRsvpUrl"))
        skipped = info.get("skipped") if ok and isinstance(info, dict) else None
        if ok:
            say(f"{typ}: set {', '.join(f'{k}={v}' for k, v in diff.items() if k not in (skipped or []))}" + (f" (skipped: {', '.join(skipped)})" if skipped else ""), "OK  ")
        else:
            say(f"{typ}: refused {json.dumps(info)[:300]}", "FIX ")
            bad += 1
    if bad:
        sys.exit(1)


def cmd_show(a):
    api = Api(a.url, a.token, a.user, a.password)
    lst, err = api.get(a.type)
    print(json.dumps(err or lst, indent=2))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--url", default=os.environ.get("STALWART_LOCAL_URL", "http://127.0.0.1:8080"))
    p.add_argument("--token", default=None)
    p.add_argument("--user", default=None)
    p.add_argument("--password", default=None)
    p.add_argument("--env", default="../.env")
    p.add_argument("--export", default="export/stalwart")
    sub = p.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("export"); e.add_argument("--out", default="export/stalwart")
    b = sub.add_parser("bootstrap"); b.add_argument("--hostname", required=True); b.add_argument("--domain", required=True); b.add_argument("--pg-password", required=True)
    ap = sub.add_parser("apply"); ap.add_argument("--domain", required=True); ap.add_argument("--dry-run", action="store_true"); ap.add_argument("--only", default="")
    t = sub.add_parser("tls"); t.add_argument("--domain", required=True); t.add_argument("--cf-token", required=True); t.add_argument("--email", required=True)
    ak = sub.add_parser("apikey"); ak.add_argument("--networks", default="172.16.0.0/12,127.0.0.0/8")
    ad = sub.add_parser("allow-docker"); ad.add_argument("--networks", default="172.16.0.0/12,127.0.0.0/8")
    s = sub.add_parser("show"); s.add_argument("type")
    c = sub.add_parser("calendar"); c.add_argument("--domain", required=True, help='the real domain, or "laptop" (leaves the RSVP address alone)')
    a = p.parse_args()
    {"export": cmd_export, "bootstrap": cmd_bootstrap, "apply": cmd_apply, "tls": cmd_tls, "apikey": cmd_apikey, "allow-docker": cmd_allow_docker, "show": cmd_show, "calendar": cmd_calendar}[a.cmd](a)


if __name__ == "__main__":
    main()
