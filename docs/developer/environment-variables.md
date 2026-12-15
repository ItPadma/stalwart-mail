# Environment Variables

Secrets live in `infra/.env` (git-ignored; template in `infra/.env.production.example`) and reach containers through `docker-compose.yml` or `docker-compose.prod.yml`.

---

## Secrets in `infra/.env`

| Variable | Used by | Purpose |
|---|---|---|
| `POSTGRES_PASSWORD` | Postgres, Stalwart | Password for `stalwart` DB user |
| `KEYCLOAK_ADMIN_PASSWORD` | Keycloak | Master admin password (`https://auth.<domain>/admin`) |
| `KEYCLOAK_DB_PASSWORD` | Keycloak, Postgres | Password for `keycloak` DB user |
| `ARCHIVE_DB_PASSWORD` | `admin-api`, Postgres | Password for `mail_archive` DB user |
| `KC_ADMIN_CLIENT_SECRET` | `admin-api` | Secret of `mail-admin-api` Keycloak service account |
| `STALWART_API_KEY` | `admin-api` | Stalwart API key (management + `Impersonate` + App passwords) |
| `MTA_HOOK_SECRET` | `admin-api`, Stalwart | Basic auth secret between Stalwart and `/admin-api/mta-hook` |
| `RESTIC_PASSWORD` | `runner.py`, `restic` | Encrypts all backups (required for every restore) |
| `STALWART_RECOVERY_PASSWORD` | Stalwart | Emergency recovery admin password (active only when emergency key is open) |
| `TELEGRAM_BOT_TOKEN` | `admin-api` (`monitor.ts`) | Bot token from `@BotFather` for Telegram alerts |
| `OFFICEBOX_<n>_USER`, `_PASSWORD`, `_TOKEN` | `runner.py`, `officebox.ts` | Per-Office-Box `rest-server` credentials & cleanup API token (unnumbered `OFFICEBOX_*` = set 1) |

---

## `admin-api` Configuration (`admin-api/src/config.ts`)

Required variables stop startup if missing.

| Variable | Default | Purpose |
|---|---|---|
| `MAIL_DOMAIN` | **required** | Mail domain (e.g. `company.test`) |
| `KEYCLOAK_URL` | **required** | Keycloak URL for API calls (`https://auth.<domain>` or `http://keycloak:8080`) |
| `KEYCLOAK_ISSUER` | **required** | Expected JWT issuer (`https://auth.<domain>/realms/company`) |
| `KEYCLOAK_REALM` | `company` | Keycloak realm name |
| `ADMIN_API_AUDIENCE` | `mail-admin-api` | Required JWT audience |
| `KC_ADMIN_CLIENT_ID` | `mail-admin-api` | Service account client ID |
| `STALWART_URL` | **required** | Stalwart URL inside Docker (`http://stalwart:8080`) |
| `PORT` | `3000` | HTTP listen port inside Docker |
| `DEFAULT_QUOTA_GB` · `DEFAULT_SHARED_QUOTA_GB` | `2` · `5` | Default mailbox quotas (GB) |
| `CLAMAV_HOST` · `CLAMAV_PORT` | `clamav` · `3310` | ClamAV daemon connection |
| `QUARANTINE_DIR` · `QUARANTINE_DAYS` | `/data/quarantine` · `30` | Quarantine directory and retention days |
| `AUDIT_FILE` · `LISTS_FILE` | `/data/audit.log` · `/data/lists.json` | Audit log and group sender rules paths |
| `BACKUP_DIR` | `/backup` | Container mount of `infra/backup` |
| `OFFICE_TIME_ZONE` | `Asia/Jakarta` | Report schedule time zone and export filenames |
| `PUBLIC_WEB_URL` · `SYSTEM_SENDER` · `MAIL_HOST` | derived from `MAIL_DOMAIN` | Links in password/calendar emails, system sender, IMAP/SMTP host for app passwords |
| `ARCHIVE_DATABASE_URL` | `""` | PostgreSQL connection string for `mail_archive` |
| `ARCHIVE_ROOT` · `ARCHIVE_ALLOWED_PATHS` | `/archive-locations` · `/mnt` | Allowed parent directories for archive locations |
| `MONITOR_DISKS` | `Mail data=/data,Backups=/backup` | Comma-separated `Label=/container/path` list shown on **Admin › Monitoring** |
| `POSTGRES_HOST` · `NGINX_HOST` | `postgres` · `nginx` | Service hosts checked by `monitor.ts` |

### Laptop-Only Variables (Never Set in Production)

| Variable | Purpose |
|---|---|
| `ALLOW_INTERNAL_RECOVERY` | Allows `@company.test` recovery emails during local testing |
| `ARCHIVE_AFTER_DAYS` | Overrides archive age in days for quick local testing |
| `NODE_EXTRA_CA_CERTS` | Trusts the laptop local test CA inside `admin-api` |
