#!/usr/bin/env python3
"""
Office mail – Stalwart settings through its management API (JMAP, urn:stalwart:jmap).
Standard library only. Used by setup.sh; can also be run by hand.

  export    laptop: save the tested settings to setup/export/stalwart/*.json
  bootstrap server, first start: answer the setup wizard (hostname, domain, PostgreSQL)
  apply     server: make the server's settings match the export (only what differs)
  tls       server: Let's Encrypt for mx.<domain> through Cloudflare (DNS-01), DKIM records to Cloudflare
  apikey    server: create the admin-api key and print it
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
SERVER_SET = {"id", "createdAt", "updatedAt", "accountKey", "accountUri", "dnsZoneFile", "lastUsed", "secretHash"}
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

    def call(self, calls, retries=20):
        body = json.dumps({"using": USING, "methodCalls": calls}).encode()
        for attempt in range(retries):
            try:
                req = urllib.request.Request(self.url, body, {"Authorization": self.auth, "Content-Type": "application/json"})
                with urllib.request.urlopen(req, timeout=60) as r:
                    return json.load(r)["methodResponses"]
            except urllib.error.HTTPError as e:
                text = e.read().decode(errors="replace")[:400]
                if e.code in (401, 403):
                    sys.exit(f"FIX  Stalwart refused the login ({e.code}). Recovery admin on? Right password/key?\n     {text}")
                if attempt == retries - 1:
                    sys.exit(f"FIX  Stalwart answered {e.code}: {text}")
            except (urllib.error.URLError, ConnectionError, TimeoutError) as e:
                if attempt == retries - 1:
                    sys.exit(f"FIX  cannot reach Stalwart at {self.url}: {e}")
            time.sleep(3)

    def one(self, method, args):
        name, res, _ = self.call([[method, args, "c"]])[0]
        if name == "error":
            return None, res
        return res, None

    def get(self, typ):
        res, err = self.one(f"x:{typ}/get", {"ids": None})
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
        res, err = api.one(f"x:{typ}/get", {"ids": ["singleton"] if kind == "S" else None, "includeSecrets": True})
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
    store = walk_str(store, lambda s: a.pg_password if s == "__POSTGRES_PASSWORD__" else s)
    if a.pg_password not in json.dumps(store):          # no laptop shape: use the documented field
        store["authSecret"] = a.pg_password
    upd = {
        "defaultHostname": a.hostname, "defaultDomain": a.domain,
        "requestTlsCertificate": False, "generateDkimKeys": True,
        "dataStore": store, "dnsServer": {"@type": "Manual"}, "publishMx": False,
        "tracer": {"@type": "Log", "path": "/var/lib/stalwart/logs/"},
    }
    res, err = api.set("Bootstrap", {"update": {"singleton": upd}})
    if err or (res and res.get("notUpdated")):
        problem = err or res.get("notUpdated")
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


def push(api, typ, args):
    """set with one retry without the properties the server refuses (read-only etc.)."""
    res, err = api.set(typ, args)
    if err:
        return False, err
    bad = (res.get("notUpdated") or {}) | (res.get("notCreated") or {})
    if not bad:
        return True, res
    for oid, e in bad.items():
        props = e.get("properties") or []
        if props:
            for section in ("update", "create"):
                if oid in args.get(section, {}):
                    for p in props:
                        args[section][oid].pop(p, None)
            res2, err2 = api.set(typ, args)
            if not err2 and not ((res2.get("notUpdated") or {}) | (res2.get("notCreated") or {})):
                return True, {"skipped": props, **res2}
            return False, err2 or (res2.get("notUpdated") or {}) | (res2.get("notCreated") or {})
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
        have, err = api.get(typ)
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
                ok, info = push(api, typ, {"update": {h["id"]: diff}})
                changed += ok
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
        ok, info = push(api, "DnsServer", {"create": {"d": {"@type": "Cloudflare", "description": "cloudflare", "secret": token}}})
        if not ok:   # some versions want the secret as an object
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
    api = Api(a.url, user=a.user, password=a.password)
    keys, err = api.get("ApiKey")
    if err:
        sys.exit(f"FIX  ApiKey not available: {err}")
    old = next((k for k in keys if k.get("description") == "admin-api"), None)
    if old:
        api.set("ApiKey", {"destroy": [old["id"]]})
    body = {"description": "admin-api"}
    shape = Path(a.export) / "ApiKey.json"
    if shape.exists():
        laptop = json.loads(shape.read_text())["list"]
        if laptop:
            body = {k: v for k, v in laptop[0].items() if k not in SERVER_SET and "secret" not in k.lower()}
            body["description"] = "admin-api"
    ok, info = push(api, "ApiKey", {"create": {"k": body}})
    if not ok:
        sys.exit(f"FIX  API key refused: {json.dumps(info)[:500]}")
    created = info["created"]["k"]
    secret = next((v for k, v in created.items() if "secret" in k.lower() and isinstance(v, str)), None)
    if not secret:
        got, _ = api.one("x:ApiKey/get", {"ids": [created["id"]], "includeSecrets": True})
        item = (got or {}).get("list", [{}])[0]
        secret = next((v for k, v in item.items() if "secret" in k.lower() and isinstance(v, str)), None)
    if not secret:
        sys.exit("FIX  key made but its secret was not returned: make one by hand (Go-Live Guide Step 11 item 8)")
    print(secret)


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
    sub.add_parser("apikey")
    s = sub.add_parser("show"); s.add_argument("type")
    a = p.parse_args()
    {"export": cmd_export, "bootstrap": cmd_bootstrap, "apply": cmd_apply, "tls": cmd_tls, "apikey": cmd_apikey, "show": cmd_show}[a.cmd](a)


if __name__ == "__main__":
    main()
