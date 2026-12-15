# Admin API Reference

All routes live under `/admin-api` and require a Keycloak bearer token (`Authorization: Bearer ...`), except:
- `GET /admin-api/health` (public)
- `GET /admin-api/export/:token` and `GET /admin-api/archive-export/:token` (one-time download token)
- `POST /admin-api/mta-hook` (Basic auth with `MTA_HOOK_SECRET`)
- `/admin-api/public/*` (public forgot/reset password, rate-limited)
- `/admin-api/officebox/*` (`OFFICEBOX_*_TOKEN` header)

**Role legend:** **S** = `mail-super-admin`, **A** = `mail-admin`, **H** = `mail-helpdesk`, **Au** = `mail-auditor`, **M** = `mail-monitoring`, **any** = any signed-in user. Errors always return `{ error: "plain sentence" }`.

---

## Core, Public & Account

| Method + path | Who | Description |
|---|---|---|
| `GET /health` | public | Liveness check (`{ ok: true }`) |
| `POST /mta-hook` | Stalwart | `rcpt` and `data` stages: accept, reject, or discard/quarantine |
| `POST /public/forgot` | public | Send password reset link (`sent`, `no-recovery`, `not-found`, `disabled`). Rate limits: 30/hr per IP, 3/hr per user, Nginx 10/min |
| `GET /public/reset/:token`, `POST /public/reset` | public (token) | Validate token (`{ valid }`) and set new password |
| `GET /me` | any | Caller's name, email, and roles |
| `GET/PUT /account/recovery-email` | any | Get or update own recovery email |
| `GET/PUT /account/time-zone` | any | Get or update own time zone |
| `GET/POST/DELETE /account/app-passwords` | any | List, create (max 5, shown once), or delete own app passwords |
| `POST /mail/can-send` | any | Check group sender rules for recipient addresses |
| `POST /mail/scan` | any | Scan one uploaded attachment (raw body, 40 MB max): `clean` / `held` / `virus` |
| `GET /mail/held-types` | any | File extensions routed to quarantine |

---

## Staff & Shared Accounts

| Method + path | Who | Description |
|---|---|---|
| `GET /staff` | S A H | Staff list (filtered by `canManage`) with status, quota, and usage |
| `POST /staff` | S A | Create staff (Keycloak user + Stalwart account) |
| `POST /staff/:id/reset-password` | S A H | Generate temporary password |
| `POST /staff/:id/disable` · `/enable` | S A | Suspend / unsuspend sign-in (revokes app passwords on suspend) |
| `POST /staff/:id/unlock` | S A H | Clear Keycloak brute-force lockout |
| `PATCH /staff/:id/quota` | S A | Change mailbox size (active staff, 90% rule) |
| `PUT /staff/:id/role` | S A (by level) | Change role (from `canGive`; signs user out) |
| `POST /staff/:id/leaver` · `/reactivate` | S A | Deactivate / reactivate account |
| `POST /staff/:id/export` | S | Generate one-time mailbox ZIP link (`/export/:token`) |
| `GET/DELETE /staff/:id/app-passwords`, `DELETE .../app-passwords/:appId` | `canManage` | List or revoke a user's app passwords |
| `GET /shared/mailboxes` | S A H | Shared mailboxes with members and quota |
| `POST /shared/mailboxes` | S A | Create shared mailbox |
| `POST /shared/mailboxes/:name/members` · `DELETE .../members/:userId` | S A | Add / remove member |
| `PATCH /shared/mailboxes/:name` · `.../quota` | S A | Edit shared mailbox or change size |
| `POST /shared/mailboxes/:name/export` · `DELETE /shared/mailboxes/:name` | S | Export or delete shared mailbox |
| `GET /shared/lists` | S A H | Group accounts with recipients and sender rules |
| `POST /shared/lists` · `PATCH` · `DELETE /shared/lists/:id` | S A | Create, edit, delete group account |
| `PUT /shared/lists/:id/recipients` · `/senders` · `/everyone` | S A | Manage group members and sender permissions |

---

## Quarantine, Archive, Backups, Monitoring, Calendar & Audit

| Method + path | Who | Description |
|---|---|---|
| `GET /quarantine` · `/quarantine/count` | S A H | List held emails; count for sidebar badge |
| `GET /quarantine/:id/preview` | S A | Preview held email |
| `POST /quarantine/:id/release` | S A | Release held email (`understood: true`) |
| `DELETE /quarantine/:id` | S A | Permanently delete held email |
| `GET /archive`, `/archive/search`, `/archive/emails/:id`, `.../eml` | S A | Overview, search, view, download `.eml` |
| `POST /archive/emails/:id/restore`, `POST /archive/export` | S A | Restore (`$restored`) or export ZIP (`/archive-export/:token`) |
| `POST /archive/run`, `POST /archive/stop` | S A | Start archive run now / stop after current email |
| `PUT /archive/settings`, `POST/PUT/DELETE /archive/locations` | S | Archive schedule, age, retention, and locations |
| `POST /archive/copy` (+ answer, cancel) | S | Copy between archive locations (Replace / Keep both / Skip) |
| `GET /backups` | S A | Settings (S only), status, history, folder checks (S only), `officeboxSets` |
| `PUT /backups/settings` | S | Save schedule & locations (`understood: true`); returns `savedAt` |
| `PUT /backups/notify` | S | Toggle daily report and failure alerts |
| `POST /backups/run` | S A | *Back up now* (`kind: "full"` is S only, `understood: true`) |
| `GET /officebox/policy`, `POST /officebox/report` | `OFFICEBOX_*_TOKEN` | Office PC fetches keep rules and posts cleanup report |
| `GET /monitoring` | S A M | Server snapshot, alert states, recipients, bot status (`pending` S only) |
| `POST /monitoring/recipients`, `DELETE /monitoring/pending/:chatId`, `DELETE /monitoring/recipients/:id`, `PUT /monitoring/alerts`, `POST /monitoring/test` | S | Manage Telegram recipients, alert toggles, and test messages |
| `GET /calendar/holidays`, `GET /calendar/teams` | any | Holidays for caller; disabled team calendars |
| `POST /calendar/notify-change`, `POST /calendar/notify-invite` | any | Team change notice; staff invitation/update/cancel/RSVP emails |
| `GET /calendar/admin/holidays` | S A H | Full holiday list for a year |
| `PUT /calendar/admin/holidays/:year`, `PUT /calendar/admin/teams/:name` | S A | Save holidays; toggle team calendar |
| `GET /audit` | S Au | Audit log (`area`, `result`, `q`, `from`, `to`, `page`, `limit`; `all=1` for CSV) |
