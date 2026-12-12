#!/usr/bin/env python3
"""
TEST ONLY: can a mail rule (Sieve) hide Stalwart's calendar emails between our own staff
without breaking the calendar (invite lands in the guest's calendar, accept/update/cancel still work)?

For the chosen people only, it turns on a mail rule that moves calendar emails (invite, update,
cancel, accept/decline) from a @<domain> sender into a folder "Calendar mail" instead of the inbox.
Nothing is deleted. "off" removes the rule again (the folder and what is in it stay).

  python3 infra/calendar-test/itip-filter-test.py status
  python3 infra/calendar-test/itip-filter-test.py on   --people ani,budi
  python3 infra/calendar-test/itip-filter-test.py off  --people ani,budi
  python3 infra/calendar-test/itip-filter-test.py cleanup  (remove the test folder "Calendar mail" and its emails)
  python3 infra/calendar-test/itip-filter-test.py headers --people budi   (mail headers of what is in the folder)
  python3 infra/calendar-test/itip-filter-test.py event --people budi --title "Check Rule"   (how Stalwart stored it)

Login: the admin-api key (STALWART_API_KEY from infra/.env or .env), or --user/--password (recovery admin).
Standard library only.
"""
import argparse
import base64
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

RULE = "calendar-mail-test"
FOLDER = "Calendar mail"
CORE = "urn:ietf:params:jmap:core"
SIEVE = "urn:ietf:params:jmap:sieve"
MAIL = "urn:ietf:params:jmap:mail"
ADMIN = "urn:stalwart:jmap"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # never through a proxy from the environment


def script(domain):
    return f'''require ["fileinto", "mailbox", "mime"];
# TEST: Stalwart's calendar emails from our own staff go to "{FOLDER}" instead of the inbox
if allof (address :domain :is "from" "{domain}",
          header :mime :anychild :contains "Content-Type" "text/calendar") {{
  fileinto :create "{FOLDER}";
  stop;
}}
'''


def read_env():
    here = Path(__file__).resolve().parent
    out = {}
    for p in (here.parent / ".env", here.parent.parent / ".env"):
        try:
            for line in p.read_text().splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    out.setdefault(k.strip(), v.strip().strip('"').strip("'"))
        except OSError:
            pass
    return out


class Api:
    def __init__(self, url, token, user, password):
        self.base = url.rstrip("/")
        if user:
            self.auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode()
        elif token:
            self.auth = "Bearer " + token
        else:
            sys.exit("No login: STALWART_API_KEY not found in infra/.env or .env; give --user/--password")

    def _send(self, path, body, ctype):
        req = urllib.request.Request(self.base + path, body, {"Authorization": self.auth, "Content-Type": ctype})
        try:
            with OPENER.open(req, timeout=60) as r:
                return json.load(r)
        except urllib.error.HTTPError as e:
            sys.exit(f"FIX  Stalwart answered {e.code}: {e.read().decode(errors='replace')[:300]}")
        except (urllib.error.URLError, OSError) as e:
            sys.exit(f"FIX  cannot reach Stalwart at {self.base}: {e}")

    def call(self, using, calls):
        res = self._send("/jmap/", json.dumps({"using": using, "methodCalls": calls}).encode(), "application/json")["methodResponses"]
        for name, args, _ in res:
            if name == "error":
                sys.exit(f"FIX  {args.get('type')}: {args.get('description', '')}")
        return res

    def upload(self, account, text):
        return self._send(f"/jmap/upload/{account}/", text.encode(), "application/sieve")["blobId"]


def accounts(api, names):
    res = api.call([CORE, ADMIN], [
        ["x:Account/query", {"limit": 500}, "q"],
        ["x:Account/get", {"#ids": {"resultOf": "q", "name": "x:Account/query", "path": "/ids"}, "properties": ["name"]}, "g"],
    ])
    have = {a["name"].lower(): a["id"] for a in res[1][1]["list"]}
    out = {}
    for n in names:
        if n.lower() not in have:
            sys.exit(f"FIX  no mailbox called '{n}'")
        out[n] = have[n.lower()]
    return out


def scripts(api, acc):
    res = api.call([CORE, SIEVE], [["SieveScript/get", {"accountId": acc, "ids": None}, "g"]])
    return res[0][1]["list"]


def folder_count(api, acc):
    res = api.call([CORE, MAIL], [["Mailbox/get", {"accountId": acc, "ids": None, "properties": ["name", "totalEmails"]}, "m"]])
    for m in res[0][1]["list"]:
        if m["name"] == FOLDER:
            return m["totalEmails"]
    return None


def cmd_status(api, people):
    for n, acc in accounts(api, people).items():
        ss = scripts(api, acc)
        rules = ", ".join(f"{s['name']}{' (ON)' if s.get('isActive') else ''}" for s in ss) or "none"
        cnt = folder_count(api, acc)
        print(f"  {n}: mail rules: {rules} · '{FOLDER}': {'no folder yet' if cnt is None else f'{cnt} email(s)'}")


def cmd_on(api, people, domain):
    for n, acc in accounts(api, people).items():
        ss = scripts(api, acc)
        other = [s["name"] for s in ss if s.get("isActive") and s["name"] != RULE]
        if other:
            print(f"SKIP {n}: another mail rule is on ({', '.join(other)}); not touched")
            continue
        old = [s["id"] for s in ss if s["name"] == RULE]
        if old:  # replace: switch off, remove, then create again
            api.call([CORE, SIEVE], [["SieveScript/set", {"accountId": acc, "onSuccessDeactivateScript": True}, "d"]])
            api.call([CORE, SIEVE], [["SieveScript/set", {"accountId": acc, "destroy": old}, "x"]])
        blob = api.upload(acc, script(domain))
        res = api.call([CORE, SIEVE], [["SieveScript/set", {"accountId": acc, "create": {"r": {"name": RULE, "blobId": blob}}, "onSuccessActivateScript": "#r"}, "c"]])
        bad = res[0][1].get("notCreated")
        print(f"FIX  {n}: rule refused {json.dumps(bad)[:300]}" if bad else f"OK   {n}: rule on")


def cmd_off(api, people, rule=RULE):
    for n, acc in accounts(api, people).items():
        mine = [s for s in scripts(api, acc) if s["name"] == rule]
        if not mine:
            print(f"OK   {n}: rule was not on")
            continue
        if any(s.get("isActive") for s in mine):
            api.call([CORE, SIEVE], [["SieveScript/set", {"accountId": acc, "onSuccessDeactivateScript": True}, "d"]])
        api.call([CORE, SIEVE], [["SieveScript/set", {"accountId": acc, "destroy": [s["id"] for s in mine]}, "x"]])
        print(f"OK   {n}: rule off (the '{FOLDER}' folder stays)")


def cmd_event(api, people, title):
    cal = "urn:ietf:params:jmap:calendars"
    for n, acc in accounts(api, people).items():
        res = api.call([CORE, cal], [
            ["CalendarEvent/query", {"accountId": acc, "limit": 500}, "q"],
            ["CalendarEvent/get", {"accountId": acc, "#ids": {"resultOf": "q", "name": "CalendarEvent/query", "path": "/ids"}}, "g"],
        ])
        found = [e for e in res[1][1]["list"] if title.lower() in (e.get("title") or "").lower()]
        print(f"  {n}: {len(found)} event(s) with '{title}' in the title")
        for e in found:
            who = {(p.get("calendarAddress") or p.get("email") or "?").replace("mailto:", ""): p.get("participationStatus") for p in (e.get("participants") or {}).values()}
            print(f"    - {e.get('title')!r} start={e.get('start')} status={e.get('status')!r} freeBusy={e.get('freeBusyStatus')!r} sequence={e.get('sequence')!r} participants={who}")


def cmd_headers(api, people):
    for n, acc in accounts(api, people).items():
        res = api.call([CORE, MAIL], [["Mailbox/get", {"accountId": acc, "ids": None, "properties": ["name"]}, "m"]])
        box = next((m["id"] for m in res[0][1]["list"] if m["name"] == FOLDER), None)
        if not box:
            print(f"  {n}: no '{FOLDER}' folder")
            continue
        res = api.call([CORE, MAIL], [
            ["Email/query", {"accountId": acc, "filter": {"inMailbox": box}, "sort": [{"property": "receivedAt", "isAscending": False}], "limit": 2}, "q"],
            ["Email/get", {"accountId": acc, "#ids": {"resultOf": "q", "name": "Email/query", "path": "/ids"}, "properties": ["subject", "headers"]}, "g"],
        ])
        for e in res[1][1]["list"]:
            print(f"\n===== {n}: {e.get('subject')}")
            for h in e.get("headers", []):
                print(f"  {h['name']}: {' '.join(h['value'].split())[:160]}")


def cmd_cleanup(api, people):
    for n, acc in accounts(api, people).items():
        res = api.call([CORE, MAIL], [["Mailbox/get", {"accountId": acc, "ids": None, "properties": ["name"]}, "m"]])
        box = next((m["id"] for m in res[0][1]["list"] if m["name"] == FOLDER), None)
        if not box:
            print(f"OK   {n}: no '{FOLDER}' folder")
            continue
        res = api.call([CORE, MAIL], [["Mailbox/set", {"accountId": acc, "destroy": [box], "onDestroyRemoveEmails": True}, "x"]])
        bad = res[0][1].get("notDestroyed")
        print(f"FIX  {n}: {json.dumps(bad)[:200]}" if bad else f"OK   {n}: '{FOLDER}' folder and its test emails removed")


def cmd_calendars(api, people):
    for n, acc in accounts(api, people).items():
        res = api.call([CORE, "urn:ietf:params:jmap:calendars"], [["Calendar/get", {"accountId": acc, "ids": None, "properties": ["name", "isDefault"]}, "c"]])
        cals = res[0][1]["list"]
        print(f"  {n}: " + (", ".join(f"'{c.get('name')}'{' (default)' if c.get('isDefault') else ''}" for c in cals) or "no calendars"))


def main():
    env = read_env()
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("cmd", choices=["status", "on", "off", "event", "headers", "cleanup", "real-off", "calendars"])
    p.add_argument("--title", default="")
    p.add_argument("--people", default="ani,budi", help="mailbox names, comma separated (default: ani,budi)")
    p.add_argument("--domain", default=env.get("MAIL_DOMAIN") or env.get("DOMAIN") or "company.test")
    p.add_argument("--url", default=os.environ.get("STALWART_LOCAL_URL", "http://127.0.0.1:8080"))
    p.add_argument("--user")
    p.add_argument("--password")
    a = p.parse_args()
    api = Api(a.url, env.get("STALWART_API_KEY"), a.user, a.password)
    people = [x.strip() for x in a.people.split(",") if x.strip()]
    if a.cmd == "status":
        cmd_status(api, people)
    elif a.cmd == "on":
        print(f"Domain: {a.domain}")
        cmd_on(api, people, a.domain)
    elif a.cmd == "real-off":  # the real rule from admin-api (comes back after an admin-api restart)
        cmd_off(api, people, "office-calendar-mail-v1")
    elif a.cmd == "calendars":
        cmd_calendars(api, people)
    elif a.cmd == "cleanup":
        cmd_cleanup(api, people)
    elif a.cmd == "headers":
        cmd_headers(api, people)
    elif a.cmd == "event":
        cmd_event(api, people, a.title)
    else:
        cmd_off(api, people)


if __name__ == "__main__":
    main()
