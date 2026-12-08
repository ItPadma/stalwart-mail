#!/usr/bin/env python3
"""
Office mail – turn the laptop's Keycloak realm export into the live server's realm file.

On the laptop, from infra/:
    python3 scripts/prepare-realm.py company-realm-laptop.json <your-domain> company-realm.json

What it changes (everything else – roles, brute force, recoveryEmail attribute, mappers, scopes, theme – stays):
  - stalwart-webui (Stalwart's own admin panel): https://mail.company.test → https://mx.<domain>
  - mail-web (the web app): http://localhost:5173 → https://mail.<domain>
  - every other company.test → <domain>
  - client secrets removed (Keycloak makes new ones; copy mail-admin-api's into .env)
  - laptop users are left out; only service accounts stay (so mail-admin-api keeps its realm-management roles)
It prints every change so you can check it.
"""
import json
import sys

if len(sys.argv) != 4:
    sys.exit(__doc__)
src, domain, dst = sys.argv[1], sys.argv[2].strip().lower(), sys.argv[3]
if "company.test" in domain or "." not in domain:
    sys.exit("Give the real domain, e.g. majujaya.co.id")

realm = json.load(open(src))
if realm.get("realm") != "company":
    sys.exit(f"This is realm '{realm.get('realm')}', expected 'company'")
changes = []


def walk(obj, fn, path=""):
    if isinstance(obj, dict):
        return {k: walk(v, fn, f"{path}.{k}") for k, v in obj.items()}
    if isinstance(obj, list):
        return [walk(v, fn, f"{path}[{i}]") for i, v in enumerate(obj)]
    if isinstance(obj, str):
        new = fn(obj)
        if new != obj:
            changes.append(f"{path}: {obj}  →  {new}")
        return new
    return obj


def for_webui(s):
    return s.replace("https://mail.company.test", f"https://mx.{domain}").replace("company.test", domain)


def for_web(s):
    return s.replace("http://localhost:5173", f"https://mail.{domain}").replace("company.test", domain)


def general(s):
    return s.replace("http://localhost:5173", f"https://mail.{domain}").replace("company.test", domain)


clients = []
for c in realm.get("clients", []):
    cid = c.get("clientId")
    fn = for_webui if cid == "stalwart-webui" else for_web if cid == "mail-web" else general
    c = walk(c, fn, f"client[{cid}]")
    if "secret" in c and c.get("publicClient") is False:
        c.pop("secret")
        changes.append(f"client[{cid}].secret: removed (Keycloak makes a new one)")
    clients.append(c)
users = realm.pop("users", []) or []
keep = [u for u in users if str(u.get("username", "")).startswith("service-account-")]
for u in keep:
    u.pop("credentials", None)
realm = walk({k: v for k, v in realm.items() if k != "clients"}, general, "realm")
realm["clients"] = clients
realm["users"] = keep
changes.append(f"users: {len(users) - len(keep)} laptop user(s) left out; kept {len(keep)} service account(s) with their roles: "
               + ", ".join(u["username"] for u in keep))

smtp = realm.get("smtpServer") or {}
if smtp.get("password"):
    changes.append("realm.smtpServer.password: exported masked – type it again in Realm settings › Email")

json.dump(realm, open(dst, "w"), indent=2)
print(f"Wrote {dst} for {domain}. {len(changes)} change(s):")
for line in changes:
    print("  " + line)
left = json.dumps(realm).count("company.test") + json.dumps(realm).count("localhost:5173")
print("Left-over company.test / localhost:5173:", left)
