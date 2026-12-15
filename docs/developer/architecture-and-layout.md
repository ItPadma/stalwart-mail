# Architecture, Project Layout & Data Storage

High-level technical overview of the Office Email platform, how its components talk, where every file lives, and where data is stored.

---

## System Architecture

The application services run in Docker Compose (`infra/docker-compose.yml` for laptop dev, `infra/docker-compose.prod.yml` for production). The backup runner and post-reboot start-order service run on the host via `systemd`.

| Part | Stack | Role |
|---|---|---|
| **Nginx** | `nginx:1.29-alpine` | Reverse proxy, TLS, Cloudflare real-IP handling, rate limits, IP allow-list for Stalwart/Keycloak admin |
| **Web app** | React 19, Vite, TypeScript, Tailwind CSS v4, TanStack Query (`frontend/`) | Mail client, calendar, account security, and Admin UI (talks JMAP to Stalwart, REST to `admin-api`) |
| **Keycloak** | `keycloak:26.8.2`, realm `company` | OIDC sign-in, 5 realm roles, staff accounts, `recoveryEmail` attribute, brute-force lockout, branded Keycloakify theme |
| **Stalwart** | `stalwart:v1` | SMTP, IMAP, JMAP mail & calendar server, Sieve filter, OIDC directory, JMAP management API |
| **admin-api** | Express 5 + TypeScript (`admin-api/`) | Staff/shared management, group sender rules, virus scan, quarantine, backups, archive, monitoring & Telegram alerts, calendar emails & reminders, password reset, app passwords, audit log |
| **ClamAV** | `clamav:1.5` (`clamd:3310`) | Scans every incoming/outgoing message (via MTA hook) and every webmail attachment upload |
| **Postgres** | `postgres:18` | Databases: `stalwart`, `keycloak`, and `mail_archive` |
| **Backup runner** | Python + `restic` + `systemd` (`infra/backup/`) | Encrypted backups to local disks and Office Box; communicates with `admin-api` via JSON files |

```mermaid
flowchart TD
    Browser["Browser (React web app)"] -->|HTTPS| Nginx["Nginx (TLS, serves web app)"]
    Nginx -->|auth.| Keycloak["Keycloak (sign-in, roles)"]
    Nginx -->|/jmap| Stalwart["Stalwart (mail, calendar, JMAP)"]
    Nginx -->|/admin-api| AdminAPI["admin-api (admin work, scan, archive, monitor)"]
    Keycloak -->|OIDC| Stalwart
    Keycloak --> Postgres["Postgres (stalwart, keycloak, mail_archive)"]
    Stalwart --> Postgres
    AdminAPI -->|mail_archive| Postgres
    Stalwart -->|MTA hook| AdminAPI
    AdminAPI -->|mgmt API| Stalwart
    AdminAPI -->|scan| ClamAV["ClamAV (antivirus)"]
    AdminAPI -->|/backup| BackupFiles["infra/backup (JSON files)"]
    BackupFiles -->|settings, status| Runner["Backup runner (host, systemd)"]
    Runner -->|restic| Locations["Locations (local & Office Box repos)"]
```

The browser never holds any backend secret: it authenticates with Keycloak and sends the JWT to Stalwart (JMAP) and `admin-api`.

---

## Project Layout

| Folder / File | What lives there |
|---|---|
| `frontend/src/api/` | `jmap.ts` (JMAP transport), `mail.ts` (mail CRUD/drafts), `calendar.ts` (JMAP calendar + repeat expansion), `admin.ts` (`admin-api` client + types) |
| `frontend/src/pages/` | User: `MailPage`, `SearchPage`, `ComposePage`, `CalendarPage`, `AccountSecurityPage`, `PasswordPages`; Admin: `AdminStaffPage`, `AdminSharedPage`, `AdminQuarantinePage`, `AdminBackupsPage`, `AdminArchivePage`, `AdminMonitoringPage`, `AdminHolidaysPage`, `AdminAuditPage` |
| `frontend/src/components/` | `AppLayout`, `Sidebar`, `ComposeForm`, `MessageView`, `MessageList`, `MessageActions`, `EmailList`, `SearchBox`, `ProfileMenu`, `RecoveryPrompt`, `AppPasswordsCard`, `Dialog`, `Menu`, `Switch`, `Notices`, `OfflineBar`, `SafeHtml`, `Avatar`, `calendar/*` |
| `frontend/src/hooks/` | `useMailApi`, `useMail`, `useAccount`, `useCalendar`, `useRoles`, `useConfirm`, `useNotice`, `usePresence`, `useOnline`, `useMinDuration`, `useMobileBar` |
| `frontend/src/config.ts` | Domain, brand name, and logo (**real company name lives only here**) |
| `admin-api/src/` | `server.ts`, `auth.ts`, `config.ts`, `stalwart.ts`, `keycloak.ts`, `clamav.ts`, `mime.ts`, `quarantine.ts`, `notifier.ts`, `monitor.ts`, `security.ts`, `audit.ts`, `zip.ts`, `util.ts`, `archive/*`, `calendar/*` |
| `admin-api/src/routes/` | `staff.ts`, `shared.ts`, `quarantine.ts`, `backups.ts`, `archive.ts`, `monitoring.ts`, `audit.ts`, `calendar.ts`, `account.ts`, `password.ts`, `officebox.ts`, `export.ts`, `mtahook.ts` |
| `keycloak-theme/` | Keycloakify login theme (`Template.tsx`, `KcPage.tsx`, `main.css`); built `.jar` in `dist_keycloak/` |
| `infra/` | Compose files, `.env.production.example`, `nginx/`, `clamav/`, `stalwart/sieve/`, `postgres-init/`, `scripts/`, `setup/`, `boot/`, `backup/`, `office-box/`, `calendar-test/` |

---

## Where Data Lives

| Data | Location | Written by | Read by |
|---|---|---|---|
| Mail, calendars, quotas, groups/lists | Postgres `stalwart` + volume `stalwart-data` | Stalwart; `admin-api` (JMAP mgmt API) | Web app, `admin-api` |
| Stalwart config (Bad list, MTA hook, Sieve, OIDC) | Postgres + volume `stalwart-etc` | Stalwart UI / `setup.sh` / `admin-api` | Stalwart |
| Users, passwords, roles, groups, `recoveryEmail` | Postgres `keycloak` | Keycloak UI; `admin-api` service account | Keycloak, `admin-api` |
| App passwords | Stalwart (`x:AppPassword`, via Impersonate) | `admin-api` (revoked on suspend/leaver) | Stalwart, `admin-api` |
| Archived mail & index | `.eml.gz` in archive location (`/data/archive`) + Postgres `mail_archive.archive_email` | `admin-api` archive engine | `admin-api`, `runner.py` |
| Audit log & sender rules | `/data/audit.log` (JSONL), `/data/lists.json` (`admin-audit` volume) | `admin-api` | `admin-api` |
| Quarantine | `/data/quarantine/<id>.eml` + `<id>.json` | MTA hook, `/mail/scan` | Quarantine page; hourly 30-day cleanup |
| Monitoring, notifications & calendar meta | `/data/monitor.json`, `/data/backup-notify.json`, `/data/` (`calendar/store.ts`) | `admin-api` | `admin-api` |
| Backup state & coordination | `infra/backup/*.json` & `logs/YYYY-MM-DD.log` (git-ignored) | Backups page, `runner.py`, archive engine | Backups page, `runner.py`, `notifier.ts`, `officebox.ts` |
| Secrets | `infra/.env` (git-ignored) | Admins / `setup.sh` | Docker Compose, `runner.py` |
