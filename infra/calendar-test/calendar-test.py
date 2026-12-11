#!/usr/bin/env python3
"""
Calendar test: checks what Stalwart can do BEFORE the calendar screens are built.

Runs against the mail server's JMAP (through nginx) as two staff members who are both members of one
shared mailbox (e.g. sales@). Each signs in with an APP PASSWORD (Account › Security › App passwords).

  T1  Session: calendar capability, the team (shared mailbox) account is visible to member A
  T2  Calendars: personal + team calendar (Stalwart makes a default one), rights
  T3  Team event by A, with "added by" saved on the event
  T4  Member B edits A's team event; is "added by / changed by" kept?
  T5  Meeting organised AS THE TEAM (organizer = team@): accepted? does B get the invitation, from whom?
  T6  Meeting organised by A personally, B invited: does B get the invitation?
  T7  (--reminder) Email reminder 15 minutes before: does it arrive? (takes about 17 minutes)
  Cleanup: every test event is deleted at the end (no cancellation emails), unless --keep.

Usage (laptop, from the project root):
  python3 infra/calendar-test/calendar-test.py --base https://mail.company.test --team sales \
      --a alice@company.test --b budi@company.test --insecure [--reminder] [--keep]
The two app passwords are asked for (not shown, not saved). Only the standard library is used.
"""
import argparse
import base64
import datetime as dt
import getpass
import json
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

TZ = "Asia/Jakarta"
WIB = dt.timezone(dt.timedelta(hours=7))
USING = ["urn:ietf:params:jmap:core", "urn:ietf:params:jmap:mail", "urn:ietf:params:jmap:calendars"]
CAL = "urn:ietf:params:jmap:calendars"
VENDOR = "company.test:"   # vendor-specific JSCalendar properties ("added by / changed by")

G, R, Y, N = "\033[32m", "\033[31m", "\033[33m", "\033[0m"
results = []


def ok(t, msg):
    results.append((t, "OK", msg)); print(f"  {G}OK{N}    {t}: {msg}")


def bad(t, msg):
    results.append((t, "NO", msg)); print(f"  {R}NO{N}    {t}: {msg}")


def note(msg):
    print(f"  {Y}NOTE{N}  {msg}")


class Client:
    def __init__(self, base, user, secret, ctx, token=False):
        self.base, self.user, self.ctx = base.rstrip("/"), user, ctx
        self.auth = f"Bearer {secret.removeprefix('Bearer ').strip()}" if token else "Basic " + base64.b64encode(f"{user}:{secret}".encode()).decode()
        self.session = self._req("GET", "/jmap/session")
        self.api = urllib.parse.urlparse(self.session["apiUrl"]).path or "/jmap/"
        self.personal = self.session["primaryAccounts"].get(CAL) or self.session["primaryAccounts"]["urn:ietf:params:jmap:mail"]
        self.mail = self.session["primaryAccounts"]["urn:ietf:params:jmap:mail"]

    def _req(self, method, path, body=None):
        req = urllib.request.Request(self.base + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                     headers={"Authorization": self.auth, "Content-Type": "application/json", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=30, context=self.ctx) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            raise RuntimeError(f"{self.user}: HTTP {e.code} on {path}: {e.read()[:300].decode(errors='replace')}") from None

    def call(self, calls):
        res = self._req("POST", self.api, {"using": USING, "methodCalls": calls})
        return {cid: (name, args) for name, args, cid in res["methodResponses"]}


def one(resp, cid, t):
    name, args = resp[cid]
    if name == "error":
        raise RuntimeError(f"{t}: server error {args.get('type')}: {args.get('description', '')}")
    return args


def created(args, key):
    if key in (args.get("created") or {}):
        return args["created"][key]["id"]
    err = (args.get("notCreated") or {}).get(key, {})
    raise RuntimeError(f"refused: {err.get('type')} {err.get('description', '')} {err.get('properties', '')}".strip())


def calendars(c, account):
    a = one(c.call([["Calendar/get", {"accountId": account, "ids": None}, "c"]]), "c", "Calendar/get")
    return a.get("list", [])


def event(title, start, calendar_id, extra=None):
    e = {"@type": "Event", "calendarIds": {calendar_id: True}, "title": title,
         "start": start.strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": TZ, "duration": "PT1H"}
    e.update(extra or {})
    return e


def participant(name, email, owner=False):
    roles = {"owner": True} if owner else {"attendee": True}
    # calendarAddress (not the old sendTo): without it Stalwart sends nothing (no ATTENDEE in the iTIP)
    return {"@type": "Participant", "name": name, "email": email, "calendarAddress": f"mailto:{email}",
            "roles": roles, "participationStatus": "accepted" if owner else "needs-action", "expectReply": not owner}


def in_calendar(c, words):
    """Is an event with this title in c's personal calendar (an invitation filed straight into it)?"""
    r = c.call([["CalendarEvent/query", {"accountId": c.personal, "filter": {"title": words}}, "q"]])
    return bool(one(r, "q", "CalendarEvent/query").get("ids"))


def find_invite(c, words, seconds):
    """Invitation for c: as an email in the inbox, or filed into the calendar. Returns a text or None."""
    end = time.time() + seconds
    while time.time() < end:
        m = find_mail(c, words, 1)
        if m:
            return f"email from {m[0]}"
        try:
            if in_calendar(c, words):
                return "filed into B's calendar"
        except RuntimeError:
            pass
        time.sleep(5)
    return None


def find_mail(c, words, seconds):
    """Waits for an email whose subject contains `words` in c's personal inbox. Returns (from, subject) or None."""
    end = time.time() + seconds
    while time.time() < end:
        r = c.call([["Email/query", {"accountId": c.mail, "filter": {"subject": words}, "sort": [{"property": "receivedAt", "isAscending": False}], "limit": 1}, "q"],
                    ["Email/get", {"accountId": c.mail, "#ids": {"resultOf": "q", "name": "Email/query", "path": "/ids"}, "properties": ["from", "subject", "receivedAt"]}, "g"]])
        lst = one(r, "g", "Email/get").get("list", [])
        if lst:
            m = lst[0]
            return (", ".join(f"{x.get('name') or ''} <{x.get('email')}>".strip() for x in m.get("from") or []), m.get("subject"))
        time.sleep(5)
    return None


def main():
    ap = argparse.ArgumentParser(description="Checks Stalwart's calendar features before the screens are built")
    ap.add_argument("--base", required=True, help="e.g. https://mail.company.test")
    ap.add_argument("--team", required=True, help="shared mailbox name, e.g. sales")
    ap.add_argument("--a", required=True, help="member A (email), a member of the shared mailbox")
    ap.add_argument("--b", required=True, help="member B (email), also a member")
    ap.add_argument("--insecure", action="store_true", help="laptop only: accept the self-signed certificate")
    ap.add_argument("--reminder", action="store_true", help="also test the 15-minute email reminder (about 17 minutes)")
    ap.add_argument("--keep", action="store_true", help="don't delete the test events")
    ap.add_argument("--tokens", action="store_true", help="sign in with web-app tokens (Bearer) instead of app passwords")
    o = ap.parse_args()
    ctx = ssl._create_unverified_context() if o.insecure else ssl.create_default_context()
    domain = o.a.split("@")[1]
    team_email = f"{o.team}@{domain}"
    stamp = dt.datetime.now(WIB).strftime("%H%M%S")
    made = []   # (client, accountId, eventId)

    what = "Web token (Bearer …)" if o.tokens else "App password"
    pa = getpass.getpass(f"{what} for {o.a}: ")
    pb = getpass.getpass(f"{what} for {o.b}: ")

    print("\n▸ T1 Session")
    a, b = Client(o.base, o.a, pa, ctx, o.tokens), Client(o.base, o.b, pb, ctx, o.tokens)
    if CAL in a.session.get("capabilities", {}):
        ok("T1", "calendar capability is on")
    else:
        bad("T1", "no urn:ietf:params:jmap:calendars in the session"); return report()
    team = next((i for i, x in a.session["accounts"].items() if not x.get("isPersonal") and x.get("name", "").split("@")[0].lower() == o.team.lower()), None)
    team_b = next((i for i, x in b.session["accounts"].items() if not x.get("isPersonal") and x.get("name", "").split("@")[0].lower() == o.team.lower()), None)
    if not team or not team_b:
        who = a if not team else b
        seen = [f"{x.get('name')} (personal)" if x.get("isPersonal") else x.get("name") for x in who.session["accounts"].values()]
        bad("T1", f"the team account '{o.team}' is not in {'A' if not team else 'B'}'s session. Accounts it sees: {seen}")
        return report()
    caps = a.session["accounts"][team].get("accountCapabilities", {})
    (ok if CAL in caps else bad)("T1", f"team account '{o.team}' visible to A and B; calendars on it: {CAL in caps}")

    try:
        print("\n▸ T2 Calendars")
        pcal = calendars(a, a.personal)
        tcal = calendars(a, team)
        ok("T2", f"A personal: {[x.get('name') for x in pcal]}")
        if tcal:
            r = tcal[0].get("myRights", {})
            ok("T2", f"team '{o.team}': {[x.get('name') for x in tcal]} · A may write: {r.get('mayWriteAll')}, delete: {r.get('mayRemoveItems', r.get('mayDelete'))}")
        else:
            raise RuntimeError("T2: the team account has no calendar")
        tid = tcal[0]["id"]
        tomorrow = (dt.datetime.now(WIB) + dt.timedelta(days=1)).replace(hour=10, minute=0, second=0, microsecond=0)

        print("\n▸ T3 Team event by A")
        title = f"TEST team event {stamp}"
        r = a.call([["CalendarEvent/set", {"accountId": team, "create": {"e": event(title, tomorrow, tid, {f"{VENDOR}addedBy": o.a})}}, "s"]])
        eid = created(one(r, "s", "T3"), "e"); made.append((a, team, eid))
        got = one(a.call([["CalendarEvent/get", {"accountId": team, "ids": [eid]}, "g"]]), "g", "T3")["list"][0]
        ok("T3", f"created in the team calendar (id {eid})")
        (ok if got.get(f"{VENDOR}addedBy") == o.a else bad)("T3", f"'added by' kept on the event: {got.get(f'{VENDOR}addedBy')!r}")

        print("\n▸ T4 Member B edits A's team event")
        r = b.call([["CalendarEvent/set", {"accountId": team_b, "update": {eid: {"title": title + " (moved by B)", f"{VENDOR}changedBy": o.b}}}, "s"]])
        u = one(r, "s", "T4")
        if eid in (u.get("updated") or {}):
            got = one(b.call([["CalendarEvent/get", {"accountId": team_b, "ids": [eid]}, "g"]]), "g", "T4")["list"][0]
            ok("T4", f"B could edit · added by {got.get(f'{VENDOR}addedBy')!r}, changed by {got.get(f'{VENDOR}changedBy')!r}")
        else:
            bad("T4", f"B could not edit: {(u.get('notUpdated') or {}).get(eid)}")

        print("\n▸ T5 Meeting organised AS THE TEAM (B invited)")
        title5 = f"TEST team meeting {stamp}"
        ev = event(title5, tomorrow + dt.timedelta(hours=2), tid, {
            "organizerCalendarAddress": f"mailto:{team_email}",
            "participants": {"org": participant(o.team, team_email, owner=True), "b": participant("B", o.b)}})
        try:
            r = a.call([["CalendarEvent/set", {"accountId": team, "sendSchedulingMessages": True, "create": {"e": ev}}, "s"]])
            e5 = created(one(r, "s", "T5"), "e"); made.append((a, team, e5))
            ok("T5", "accepted with organizer = " + team_email)
            m = find_invite(b, title5, 90)
            (ok if m else bad)("T5", f"B got the invitation: {m}" if m else "no invitation for B after 90 s")
        except RuntimeError as e:
            bad("T5", str(e))

        print("\n▸ T6 Meeting organised by A personally (B invited)")
        title6 = f"TEST personal meeting {stamp}"
        pid = pcal[0]["id"] if pcal else None
        ev = event(title6, tomorrow + dt.timedelta(hours=4), pid, {
            "organizerCalendarAddress": f"mailto:{o.a}",
            "participants": {"org": participant("A", o.a, owner=True), "b": participant("B", o.b)}})
        try:
            r = a.call([["CalendarEvent/set", {"accountId": a.personal, "sendSchedulingMessages": True, "create": {"e": ev}}, "s"]])
            e6 = created(one(r, "s", "T6"), "e"); made.append((a, a.personal, e6))
            ok("T6", "accepted")
            m = find_invite(b, title6, 90)
            (ok if m else bad)("T6", f"B got the invitation: {m}" if m else "no invitation for B after 90 s")
        except RuntimeError as e:
            bad("T6", str(e))

        if o.reminder:
            print("\n▸ T7 Email reminder 15 minutes before (waits about 17 minutes)")
            title7 = f"TEST reminder {stamp}"
            start = (dt.datetime.now(WIB) + dt.timedelta(minutes=17)).replace(second=0, microsecond=0)
            ev = event(title7, start, pid, {"alerts": {"r": {"@type": "Alert", "action": "email",
                                                             "trigger": {"@type": "OffsetTrigger", "offset": "-PT15M", "relativeTo": "start"}}}})
            try:
                r = a.call([["CalendarEvent/set", {"accountId": a.personal, "create": {"e": ev}}, "s"]])
                e7 = created(one(r, "s", "T7"), "e"); made.append((a, a.personal, e7))
                due = start - dt.timedelta(minutes=15)
                note(f"event at {start:%H:%M}, reminder due at {due:%H:%M}; waiting until {due + dt.timedelta(minutes=3):%H:%M}")
                time.sleep(max(0, (due - dt.datetime.now(WIB)).total_seconds() - 30))
                m = find_mail(a, title7, 210)
                (ok if m else bad)("T7", f"reminder email arrived from {m[0]}" if m else "no reminder email (Stalwart minimum may be 1 hour: minTriggerInterval)")
            except RuntimeError as e:
                bad("T7", str(e))
    except RuntimeError as e:
        bad("STOP", str(e))
    finally:
        if made and not o.keep:
            print("\n▸ Cleanup")
            for c, acc, eid in made:
                try:
                    c.call([["CalendarEvent/set", {"accountId": acc, "sendSchedulingMessages": False, "destroy": [eid]}, "d"]])
                except Exception as e:  # noqa: BLE001
                    note(f"could not delete {eid}: {e}")
            note(f"{len(made)} test events deleted (invitation emails / events on B's side stay; delete them by hand)")
    report()


def report():
    print("\n▸ Result")
    for t, s, m in results:
        print(f"  {G if s == 'OK' else R}{s}{N}  {t}  {m}")
    print("\nSend this output to Claude.")


if __name__ == "__main__":
    try:
        main()
    except RuntimeError as e:
        print(f"\n  {R}STOP{N}  {e}"); sys.exit(1)
