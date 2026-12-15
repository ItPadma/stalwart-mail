# Environment Setup & Variables

How to create `infra/.env` and the list of all environment variable names needed by the stack. Never commit `infra/.env` or put real values in documentation.

---

## How to Set Up `infra/.env`

### Option A: Automated (recommended for production)
```bash
infra/setup/setup.sh config <domain>
```
This copies `infra/.env.production.example` to `infra/.env` (`chmod 600`) and generates fresh random values for every empty secret.

### Option B: Manual
```bash
cd infra
cp .env.production.example .env
chmod 600 .env

# Generate random secrets to fill into .env:
for i in 1 2 3 4 5 6; do openssl rand -hex 24; done
openssl rand -base64 32   # for RESTIC_PASSWORD
```
Keep a copy of the filled `infra/.env` in your password manager (restores require the exact same values).

---

## Variables Needed in `infra/.env`

### Core & Data Paths
| Variable | Purpose |
|---|---|
| `COMPOSE_FILE` | Set to `docker-compose.prod.yml` on the live server |
| `DOMAIN` | Mail domain (the part after `@`) |
| `STALWART_DIR`, `POSTGRES_DIR`, `ADMIN_API_DIR`, `ARCHIVE_DIR`, `BACKUP_DIR`, `BACKUP_STAGING_DIR` | Host data directories (default to `/data/...`) |

### Required Secrets
| Variable | Used by |
|---|---|
| `POSTGRES_PASSWORD` | Postgres & Stalwart (`stalwart` DB) |
| `KEYCLOAK_DB_PASSWORD` | Postgres & Keycloak (`keycloak` DB) |
| `ARCHIVE_DB_PASSWORD` | Postgres & `admin-api` (`mail_archive` DB) |
| `KEYCLOAK_ADMIN_PASSWORD` | Keycloak master admin |
| `KC_ADMIN_CLIENT_SECRET` | `admin-api` (`mail-admin-api` client secret, created in Keycloak) |
| `STALWART_API_KEY` | `admin-api` (Stalwart API key with `Impersonate` + App passwords) |
| `STALWART_RECOVERY_PASSWORD` | Stalwart emergency recovery admin (only active when enabled) |
| `MTA_HOOK_SECRET` | Basic auth between Stalwart and `/admin-api/mta-hook` |
| `RESTIC_PASSWORD` | `runner.py` & `restic` backup encryption |

### Optional / Phase 2
| Variable | Used by |
|---|---|
| `TELEGRAM_BOT_TOKEN` | `admin-api` Telegram monitoring alerts (new bot per server) |
| `OFFICEBOX_<n>_USER`, `OFFICEBOX_<n>_PASSWORD`, `OFFICEBOX_<n>_TOKEN` | Per-Office-Box `rest-server` login & cleanup token (unnumbered `OFFICEBOX_*` = set 1) |

---

## Container Settings (`admin-api`)

Set automatically in `docker-compose.prod.yml` (or overridden in `docker-compose.yml` for local dev):
- **Required:** `MAIL_DOMAIN`, `KEYCLOAK_URL`, `KEYCLOAK_ISSUER`, `STALWART_URL`
- **With defaults:** `PORT` (`3000`), `KEYCLOAK_REALM` (`company`), `ADMIN_API_AUDIENCE` (`mail-admin-api`), `KC_ADMIN_CLIENT_ID` (`mail-admin-api`), `DEFAULT_QUOTA_GB` (`2`), `DEFAULT_SHARED_QUOTA_GB` (`5`), `CLAMAV_HOST` (`clamav`), `CLAMAV_PORT` (`3310`), `QUARANTINE_DIR` (`/data/quarantine`), `QUARANTINE_DAYS` (`30`), `AUDIT_FILE` (`/data/audit.log`), `LISTS_FILE` (`/data/lists.json`), `BACKUP_DIR` (`/backup`), `OFFICE_TIME_ZONE` (`Asia/Jakarta`), `PUBLIC_WEB_URL`, `SYSTEM_SENDER`, `MAIL_HOST`, `ARCHIVE_DATABASE_URL`, `ARCHIVE_ROOT` (`/archive-locations`), `ARCHIVE_ALLOWED_PATHS` (`/mnt`), `MONITOR_DISKS`, `POSTGRES_HOST` (`postgres`), `NGINX_HOST` (`nginx`)
- **Laptop dev only (never set in production):** `ALLOW_INTERNAL_RECOVERY`, `ARCHIVE_AFTER_DAYS`, `NODE_EXTRA_CA_CERTS`
