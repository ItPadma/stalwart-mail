# System Process Flows

Step-by-step technical flows for authentication, email sending & scanning, quarantine release, backups, and calendar emails.

---

## 1. Sign-In Flow (OIDC)

```mermaid
sequenceDiagram
    participant U as Browser (mail-web)
    participant K as Keycloak (realm company)
    participant S as Stalwart (/jmap)
    participant A as admin-api (/admin-api)

    U->>K: Redirect to OIDC login (saves return URL in sessionStorage)
    K-->>U: JWT (audiences: stalwart, mail-admin-api; roles; groups)
    U->>S: JMAP calls with Bearer token
    S-->>U: Auto-provisions/loads account & shared groups via OIDC directory
    U->>A: REST calls with Bearer token
    A-->>U: auth.ts verifies issuer, audience, realm_access roles
```

---

## 2. Sending & Receiving Mail (MTA Hook + ClamAV)

### Outgoing message
1. **On attach:** Compose uploads the file to `POST /admin-api/mail/scan` → ClamAV returns `clean`, `held` (risky type, encrypted, or oversized), or `virus` (refused immediately).
2. **Pre-send:** `POST /admin-api/mail/can-send` verifies group sender rules for any mailing list recipients.
3. **Submit:** Web app runs JMAP `Email/set` + `EmailSubmission/set`.
4. **MTA hook (`rcpt` stage):** Rejects unauthorized group senders with *"You can't send to X. Please contact your administrator."*
5. **MTA hook (`data` stage):** Scans full message. Outgoing virus → reject. Held file type → stored in `/data/quarantine/` and discarded (`forbiddenToSend` 250 → UI shows *"waiting for approval"*). Clean → accept.

### Incoming message
1. Same MTA hook `data` stage scans every incoming message with ClamAV.
2. Virus or held type → saved as `/data/quarantine/<id>.eml` + `<id>.json`, discarded, and logged as `quarantine.hold` in `/data/audit.log`.
3. Sieve script `block-attachments` acts as a second safety net (skips messages with a valid `X-Office-Release` HMAC).

### Quarantine release
1. Admin previews and ticks *"I understand the consequences"* (`understood: true`).
2. `admin-api` signs the message with `X-Office-Release` (HMAC) and imports or submits it via Stalwart `Impersonate`.
3. MTA hook and Sieve verify the HMAC and pass it through; quarantine files are deleted.

---

## 3. Backup & Office Box Flow

```mermaid
flowchart LR
    UI["Admin › Backups"] -->|writes run-now.json / settings.json| Files["infra/backup/*.json"]
    Files -->|office-mail-backup-now.path / timer| Runner["runner.py (host)"]
    Runner -->|pg_dump + tar + restic| Local["Local restic repo"]
    Runner -->|restic over WireGuard| OB["Office Box (rest-server --append-only)"]
    Runner -->|writes status.json & officebox-sets.json| Files
    OBCleanup["Office PC cleanup.py"] -->|GET /officebox/policy & POST /report| API["admin-api"]
```

- **Instant triggers:** `office-mail-backup-now.path` triggers `runner.py` immediately on `run-now.json`; `office-mail-backup-check.path` runs `runner.py --check` on `settings.json` changes (UI polls up to 30 s).
- **Backup set lock:** `runner.py` records each location's restic repo ID in `infra/backup/repo-ids.json` and fails with `setProblem: missing | different` instead of silently running `restic init`.
- **Office box auth:** `runner.py` writes `tokenSha256` fingerprints (never plaintext secrets) to `infra/backup/officebox-sets.json`; `routes/officebox.ts` matches incoming tokens by hash.

---

## 4. Calendar & Custom Staff Emails

1. **Mail rule (`office-calendar-mail-v2`):** Installed automatically on every mailbox by `admin-api/src/calendar/invites.ts`. Moves Stalwart's auto-generated internal calendar emails (`Auto-Submitted: auto-generated` + `text/calendar`) into **Calendar updates** (marked read; not discarded, so Stalwart still processes the invite into the calendar).
2. **Cleanup:** `admin-api` purges auto-generated messages older than 1 minute from **Calendar updates** every 5 minutes; `Sidebar.tsx` hides the folder.
3. **Custom emails:** After create, edit, delete, or RSVP, the web app calls `POST /admin-api/calendar/notify-invite`. `admin-api` reads each guest's copy by `uid`, verifies organiser/team membership, and emails each guest in their own time zone with a deep link (`/calendar?event=<uid>&date=…`). External guests still receive Stalwart's standard iMIP `.ics` email.
4. **Team answers:** Because Stalwart does not propagate RSVPs to a shared account's copy, `admin-api` writes the guest's answer to the team calendar (`CalendarEvent/set`, `sendSchedulingMessages: false`) and notifies the team inbox.
5. **Reminders:** `admin-api/src/calendar/reminders.ts` runs every 2 minutes to send reminder emails for upcoming events and repeating series.

> **Known Stalwart free-edition limits:** iTIP/iMIP templates and RSVP pages cannot be customized; `CalendarEvent/query` with `after`/`before` matches only a series' first occurrence (handled with a second `{before}` query + client-side expansion); `properties` filtering on `get` drops `recurrenceRules`.
