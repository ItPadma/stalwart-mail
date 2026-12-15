# Development, Conventions & Testing

How to run the project locally, follow the codebase conventions, and verify changes before committing.

---

## Local Development Commands

From `~/projects/office-email`:

```bash
# Start backend containers (Postgres, Stalwart, Keycloak, ClamAV, admin-api, Nginx)
cd infra && docker compose up -d

# Run web app with hot reload (http://localhost:5173)
cd frontend && npm run dev

# Build & type-check frontend
cd frontend && npm run build

# Lint frontend
cd frontend && npm run lint

# Type-check admin-api / rebuild container
cd admin-api && npx tsc --noEmit
cd infra && docker compose up -d --build admin-api
cd infra && docker compose logs --tail 40 admin-api

# Rebuild Keycloak login theme (requires Maven), then restart Keycloak + Nginx
cd keycloak-theme && npm run build-keycloak-theme
cd infra && docker compose restart keycloak && sleep 60 && docker compose restart nginx

# Syntax-check Python backup/office-box scripts
python3 -m py_compile infra/backup/runner.py infra/office-box/cleanup.py
```

---

## Coding & UI Conventions

### Adding a new Admin page
1. Add a route file in `admin-api/src/routes/`, mount it in `server.ts`, and guard every handler with `requireRole(...)`.
2. Validate request bodies with `zod`; return errors as `{ error: "a plain sentence for the admin" }`.
3. Call `audit(admin, action, target, result, detail)` on every change (success or failure).
4. Add API client functions/types in `frontend/src/api/admin.ts`, page in `frontend/src/pages/`, route in `App.tsx`, and nav link in `Sidebar.tsx` matching the API roles.

### Audit log, risky actions & wording
- **Audit log:** `action = area.verb` (e.g. `staff.quota`, `backup.location.edit`); `detail` = one plain sentence a non-programmer understands. New areas need an entry in `routes/audit.ts` and a label in `AdminAuditPage.tsx`.
- **Risky actions** (release, delete, schedule/location change, Full backup): show a review pop-up listing consequences + checkbox *"I understand the consequences."* The API rejects requests without `understood: true`.
- **UI:** Use `Dialog` (centred portal), `useConfirm`, and `useNotice`. Fixed-choice dropdowns use custom selects; all times are 24-hour.
- **Agreed wording:**

| Say | Not |
|---|---|
| Periodic backup (every N hours) | Scheduled, Hourly |
| Success / Failed | OK, Problems only |
| Saved backups limit | Quota, Recent backups |
| Default (badge) | Default always on |
| Deactivate (leaver) | Delete user |
| Up to a few minutes (nightly pause) | Minutes or hours |

- **Confidentiality:** The real company name lives **only** in `frontend/src/config.ts` — never in docs, commits, or messages. Never commit `.env` or runtime files (`infra/backup/*.json`, `logs/`).

---

## Pre-Commit Test Checklist

| Area | How to test |
|---|---|
| **Build & types** | `cd frontend && npm run build` and `cd admin-api && npx tsc --noEmit` both pass |
| **Virus scan** | Attach or send the EICAR test file: refused on attach, quarantined via MTA hook |
| **Held file types** | Send a `.xlsm`: *"waiting for approval"* for sender, entry in Quarantine; Release delivers it |
| **Sender rules** | Send to a restricted group account: refused with *"You can't send to X"* |
| **Calendar** | `python3 infra/calendar-test/itip-filter-test.py status` and `calendars` show `office-calendar-mail-v2 (ON)` and `'Calendar'` |
| **Backups** | *Back up now* starts immediately → history shows Success; `restic -r <repo> snapshots` lists it |
| **Roles & Audit** | Each role sees only its pages (API returns `403` for others); actions appear in **Admin › Audit log** |
| **Git hygiene** | `git status` shows no `.env`, `infra/backup/*.json`, or logs |
