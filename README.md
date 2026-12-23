# Office Email

Self-hosted corporate email, calendar, archive, and administration platform built on **Stalwart Mail Server**, **Keycloak**, **PostgreSQL**, **ClamAV**, **Nginx**, an **Express + TypeScript** admin API, and a **React + Vite + TypeScript** web app.

---

## Documentation Menu

Choose the section that fits what you need:

### 1. User Guide (For All Staff)
Plain-language guides for everyday email and calendar use:
- [**Getting Started & Account Security**](docs/user-guide/getting-started.md) — First sign-in, recovery email, forgot password, lockouts, and phone/Outlook app passwords
- [**Email Guide**](docs/user-guide/email.md) — Reading, searching, sending email, attachment & virus scan rules (`.xlsm` / ClamAV), and shared mailboxes
- [**Calendar Guide**](docs/user-guide/calendar.md) — Creating meetings, invitations & RSVPs, team calendars, holidays, and time zones
- [**Terms & Conditions (Sample)**](docs/user-guide/terms-and-acceptable-use.md) — Internal staff email, mobile app, quarantine, archiving, offboarding, and video meeting policy template

### 2. Admin Guide (By Admin Sidebar Sub-Menu)
Step-by-step operations for IT admins, helpdesk, monitoring, and auditors:
- [**Roles & Permissions**](docs/admin-guide/roles-and-permissions.md) — The 5 roles (`mail-super-admin`, `mail-admin`, `mail-helpdesk`, `mail-monitoring`, `mail-auditor`) and hierarchy
- [**Staff, Shared Mailboxes & Group Accounts**](docs/admin-guide/staff-and-shared-accounts.md) — Onboarding, quotas, suspending/deactivating, exports, shared inboxes, and group sender rules
- [**Quarantine & Email Security**](docs/admin-guide/quarantine-and-security.md) — Reviewing held attachments, releasing safely, ClamAV health, and sign-in lockouts
- [**Email Archive**](docs/admin-guide/archive.md) — Nightly archiving, searching, restoring, exporting, and connecting/moving archive disks
- [**Backups & Office Box**](docs/admin-guide/backups-and-office-box.md) — Schedules, instant *Back up now*, Office Box setup, and replaced backup disks
- [**Monitoring, Alerts & Daily Checks**](docs/admin-guide/monitoring-and-alerts.md) — 2-minute morning routine, Telegram bot setup, and alert response table
- [**Audit Log & Holidays**](docs/admin-guide/audit-log-and-holidays.md) — Reviewing/exporting CSV audit logs and managing national holidays & *cuti bersama*

### 3. Developer Guide
Technical reference for programmers maintaining or extending the platform:
- [**Architecture, Layout & Data Storage**](docs/developer/architecture-and-layout.md) — System diagram, tech stack, folder map, and where every piece of data lives
- [**System Process Flows**](docs/developer/flows.md) — Sign-in (OIDC), sending/receiving mail (MTA hook + ClamAV), quarantine release, backups, and calendar flows
- [**Admin API Reference**](docs/developer/api-reference.md) — Complete `/admin-api` endpoint list, required roles, and error format
- [**Environment Setup & Variables**](docs/developer/environment-variables.md) — How to set up `infra/.env` and all required variable names
- [**Development, Conventions & Testing**](docs/developer/development-and-testing.md) — Local dev commands, UI/coding conventions, and pre-commit checklist
- [**Security Checks & Verification Guide**](docs/developer/security-testing.md) — Automated CI scans (gitleaks, npm audit, Trivy), `authz-test.sh` role checks, TLS/header checks, ZAP baseline, and business-logic protections
- [**Android APK (Capacitor) Guide**](docs/developer/android-apk.md) — Syncing, building, testing, and customizing the Android APK

### 4. Deployment, Recovery & Backup Server
Infrastructure setup and disaster recovery:
- [**Setup Script Manual**](docs/deployment/setup-script-manual.md) — Automated staged VPS deployment with `infra/setup/setup.sh`
- [**Go-Live Guide**](docs/deployment/go-live-guide.md) — Manual step-by-step VPS setup, Cloudflare DNS, TLS, Stalwart, Keycloak, pre-launch tests, and troubleshooting
- [**Restore, Lockout Recovery & Updates**](docs/deployment/restore-and-recovery.md) — Daily Docker commands, Stalwart-only & full server restore, emergency key recovery, and monthly updates
- [**Immutable Backup Server Guide**](docs/deployment/immutable-backup-server.md) — Dedicated ransomware-resistant backup server (`restic` + `rest-server --append-only` + WireGuard + ZFS + optional S3 Object Lock)

---

## Quick Start (Local Development)

```bash
# 1. Configure infra/.env (see docs/developer/environment-variables.md) and start backend services
cd infra && docker compose up -d

# 2. Run the web app with hot reload (http://localhost:5173)
cd ../frontend && npm install && npm run dev
```

Common checks before committing:

```bash
cd frontend && npm run lint && npm run build
cd ../admin-api && npx tsc --noEmit
python3 -m py_compile ../infra/backup/runner.py ../infra/office-box/cleanup.py
```

---

## Automated Security & Verification

Every push/PR to `master` and a weekly Monday schedule run [`.github/workflows/security.yml`](.github/workflows/security.yml):

* **Secret scan (`gitleaks`):** Scans full git history (`fetch-depth: 0`) for leaked passwords, tokens, or private keys.
* **Dependency audit (`npm audit`):** Fails on High/Critical vulnerabilities in `admin-api` and `frontend` production dependencies (`--omit=dev`).
* **Repo & config scan (`Trivy fs`):** Scans lockfiles and configs for fixable High/Critical CVEs (skipping the offline `keycloak-theme` lockfile).
* **Docker image scan (`Trivy image`):** Builds `admin-api/Dockerfile` (which strips `npm`/`corepack`/`yarn` from the runtime stage) and scans Alpine OS + Node runtime files.
* **Updating dependencies on demand:** Run `npm outdated` and `npm update` in `admin-api/` or `frontend/` whenever you're actively working on updates.
* **Live server checks:** Use `infra/scripts/authz-test.sh` (roles + JMAP IDOR), `sslscan`, and OWASP ZAP passive baseline against your lab or live VPS.

See [**Security Checks & Verification Guide**](docs/developer/security-testing.md) for the full step-by-step instructions.
