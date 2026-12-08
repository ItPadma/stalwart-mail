#!/usr/bin/env python3
"""
Office mail – Cloudflare DNS records through the Cloudflare API (standard library only).

  records  make sure mail/auth (proxied), mx (DNS only), MX, SPF and DMARC exist with the right values
  show     list the zone's records
  settings SSL Full (strict), Always Use HTTPS, minimum TLS 1.2 (needs a token with Zone Settings: Edit;
           with the plain "Edit zone DNS" token it only prints what to click)

Token: read from /root/.secrets/cloudflare.ini (the certbot file) or --token.
Never deletes a record: a wrong one is reported, and changed only with --fix.
"""
import argparse
import json
import re
import sys
import urllib.error
import urllib.request

API = "https://api.cloudflare.com/client/v4"


def token_from(path):
    try:
        m = re.search(r"dns_cloudflare_api_token\s*=\s*(\S+)", open(path).read())
        return m.group(1) if m else None
    except OSError:
        return None


class CF:
    def __init__(self, token):
        self.token = token

    def req(self, method, path, body=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(API + path, data, method=method,
                                   headers={"Authorization": "Bearer " + self.token, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(r, timeout=30) as resp:
                return json.load(resp)
        except urllib.error.HTTPError as e:
            try:
                return json.loads(e.read())
            except Exception:
                return {"success": False, "errors": [{"message": f"HTTP {e.code}"}]}

    def zone(self, domain):
        r = self.req("GET", f"/zones?name={domain}")
        if not r.get("success"):
            sys.exit(f"FIX  Cloudflare refused the token: {r.get('errors')}")
        if not r["result"]:
            sys.exit(f"FIX  {domain} is not in this Cloudflare account (or the token is for another zone)")
        z = r["result"][0]
        if z.get("status") != "active":
            print(f"NOTE zone status is '{z.get('status')}': nameservers at the registrar must be {z.get('name_servers')}")
        return z["id"]

    def records(self, zid):
        out, page = [], 1
        while True:
            r = self.req("GET", f"/zones/{zid}/dns_records?per_page=100&page={page}")
            out += r.get("result", [])
            if page >= r.get("result_info", {}).get("total_pages", 1):
                return out
            page += 1


def wanted(domain, ip):
    return [
        dict(type="A", name=f"mail.{domain}", content=ip, proxied=True),
        dict(type="A", name=f"auth.{domain}", content=ip, proxied=True),
        dict(type="A", name=f"mx.{domain}", content=ip, proxied=False),
        dict(type="MX", name=domain, content=f"mx.{domain}", priority=10),
        dict(type="TXT", name=domain, content="v=spf1 mx ~all", match="v=spf1"),
        dict(type="TXT", name=f"_dmarc.{domain}", content=f"v=DMARC1; p=none; rua=mailto:postmaster@{domain}", match="v=DMARC1"),
    ]


def same(have, want):
    if have["content"].strip('"') != want["content"]:
        return False
    if "proxied" in want and bool(have.get("proxied")) != want["proxied"]:
        return False
    if "priority" in want and have.get("priority") != want["priority"]:
        return False
    return True


def cmd_records(cf, a):
    zid = cf.zone(a.domain)
    have = cf.records(zid)
    bad = 0
    reported = set()
    for w in wanted(a.domain, a.ip):
        found = [h for h in have if h["type"] == w["type"] and h["name"] == w["name"]
                 and (not w.get("match") or h["content"].strip('"').startswith(w["match"]))]
        label = f"{w['type']:<4} {w['name']}"
        body = {k: v for k, v in w.items() if k != "match"}
        body["ttl"] = 1
        if not found:
            r = cf.req("POST", f"/zones/{zid}/dns_records", body)
            print(("OK   " if r.get("success") else "FIX  ") + f"{label} → {w['content']} " + ("added" if r.get("success") else str(r.get("errors"))))
            bad += 0 if r.get("success") else 1
            continue
        if any(same(h, w) for h in found):
            print(f"OK   {label} → {w['content']}" + (" (proxied)" if w.get("proxied") else ""))
            continue
        h = found[0]
        reported.add(h['id'])
        if a.fix:
            r = cf.req("PATCH", f"/zones/{zid}/dns_records/{h['id']}", body)
            print(("OK   " if r.get("success") else "FIX  ") + f"{label}: was {h['content']} → now {w['content']}")
            bad += 0 if r.get("success") else 1
        else:
            bad += 1
            print(f"FIX  {label} is '{h['content']}' (proxied={h.get('proxied')}), expected '{w['content']}'"
                  + (f" proxied={w['proxied']}" if "proxied" in w else "") + "  → run again with --fix to change it")
    others = [h for h in have if h["type"] == "MX" and h["name"] == a.domain and h["content"] != f"mx.{a.domain}" and h["id"] not in reported]
    for h in others:
        bad += 1
        print(f"FIX  extra MX {h['content']}: mail may go there; remove it in Cloudflare if it is old")
    print("DKIM records: published by Stalwart itself (stage 'stalwart').")
    sys.exit(1 if bad else 0)


def cmd_show(cf, a):
    zid = cf.zone(a.domain)
    for h in sorted(cf.records(zid), key=lambda x: (x["type"], x["name"])):
        print(f"{h['type']:<5} {h['name']:<40} {'proxied ' if h.get('proxied') else ''}{h['content'][:80]}")


def cmd_settings(cf, a):
    zid = cf.zone(a.domain)
    for key, val, label in [("ssl", "strict", "SSL/TLS mode Full (strict)"), ("always_use_https", "on", "Always Use HTTPS"),
                            ("min_tls_version", "1.2", "Minimum TLS 1.2")]:
        r = cf.req("PATCH", f"/zones/{zid}/settings/{key}", {"value": val})
        print(("OK   " if r.get("success") else "TODO ") + label + ("" if r.get("success") else "  → set it by hand in Cloudflare (token has no Zone Settings permission)"))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--token-file", default="/root/.secrets/cloudflare.ini")
    p.add_argument("--token")
    p.add_argument("--domain", required=True)
    sub = p.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("records"); r.add_argument("--ip", required=True); r.add_argument("--fix", action="store_true")
    sub.add_parser("show")
    sub.add_parser("settings")
    a = p.parse_args()
    tok = a.token or token_from(a.token_file)
    if not tok:
        sys.exit(f"FIX  no Cloudflare token: run the 'certs' stage first (it writes {a.token_file})")
    cf = CF(tok)
    {"records": cmd_records, "show": cmd_show, "settings": cmd_settings}[a.cmd](cf, a)


if __name__ == "__main__":
    main()
