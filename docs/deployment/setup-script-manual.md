# Setup Script Manual (`infra/setup/setup.sh`)

Automated, staged deployment script for setting up a fresh production VPS from a tested laptop environment. Every stage is idempotent: if any check prints **FIX**, resolve it and re-run that stage.

For the manual step-by-step equivalent, see the [Go-Live Guide](go-live-guide.md).

> **Confidentiality rule:** Keep the real company name **only** in `frontend/src/config.ts`. Never put real company names, secrets, or `infra/.env` files in documentation or git commits (`company.test` and `<domain>` are used as placeholders).

---

## Quick Reference

```bash
infra/setup/setup.sh <stage> [options]
infra/setup/setup.sh status              # shows completed stages (tracked in infra/setup/.state)
```

| Phase | Command | `sudo`? | What it does |
|---|---|---|---|
| **Laptop** | `setup.sh export <domain>` | No | Exports Keycloak realm (rewritten for `<domain>`), Stalwart settings, and login theme `.jar` into `infra/setup/export/` |
| **Laptop** | `setup.sh test` | No | Rehearses `start` + `stalwart` in an isolated test copy (`~/golive-test`, port `18080`) without touching dev |
| **Laptop** | `setup.sh test-clean` | No | Deletes all `golivetest` containers, volumes, and `~/golive-test` |
| **1. Base** | `sudo setup.sh base [--disk /dev/vdb]` | Yes | Timezone (`Asia/Jakarta`), OS updates, packages, Docker Engine, optional `/data` disk format & mount |
| **2. Config** | `setup.sh config [<domain>]` | No | Creates `infra/.env` with fresh secrets, adds office IP to `admin-allow.conf`, sets domain in `config.ts`, builds web app |
| **3. Certs** | `sudo setup.sh certs` | Yes | Saves Cloudflare API token (`/root/.secrets/cloudflare.ini`), issues Let's Encrypt cert for `mail.`, `auth.`, `mx.<domain>`, installs Nginx reload hook |
| **4. DNS** | `sudo setup.sh dns [--fix]` | Yes | Creates/checks Cloudflare DNS records & SSL settings, checks PTR and outgoing port 25 |
| **5. Start** | `setup.sh start` | Prompts once | Copies laptop exports, runs `prepare-server.sh`, starts Postgres (checks 3 DBs), bootstraps Stalwart, imports Keycloak realm, creates `admin` + your Super Admin user |
| **6. Stalwart** | `setup.sh stalwart [--dry-run]` | Prompts once | Applies tested Stalwart settings (limits, Sieve, Bad list, MTA hook, OIDC, calendar), creates `STALWART_API_KEY`, requests `mx.` ACME cert, closes temporary recovery login |
| **7. Apps** | `setup.sh apps` | No | Builds & starts `admin-api`, ClamAV, and Nginx; waits for ClamAV health; probes HTTPS endpoints locally |
| **8. Backup** | `sudo setup.sh backup` | Yes | Installs all 5 backup `systemd` units + `office-mail-boot.service`, runs first backup, verifies snapshot |
| **9. Check** | `setup.sh check` | No | Runs `infra/scripts/golive-check.sh` (read-only full check) |

---

## Step-by-Step Workflow

### On the Laptop
```bash
# Optional dry rehearsal (requires Docker Compose 2.24.4+):
infra/setup/setup.sh test
infra/setup/setup.sh test-clean

# Export realm, Stalwart config, and login theme for your live domain:
infra/setup/setup.sh export <domain>

# Copy to the VPS (after cloning the repo there):
scp -r infra/setup/export mailadmin@<server-ip>:office-email/infra/setup/
```

### On the VPS (as uid-1000 user, e.g. `mailadmin`)
```bash
cd ~ && git clone <your-repo-url> office-email && cd office-email

sudo infra/setup/setup.sh base --disk /dev/vdb   # then log out & back in for docker group
infra/setup/setup.sh config <domain>             # save infra/.env in password manager!
sudo infra/setup/setup.sh certs
sudo infra/setup/setup.sh dns                    # add --fix to update mismatched records
infra/setup/setup.sh start                       # save printed admin & super-admin passwords!
infra/setup/setup.sh stalwart                    # add --dry-run first to preview
infra/setup/setup.sh apps
sudo infra/setup/setup.sh backup
infra/setup/setup.sh check
```

### After the Script
1. Sign in at `https://mail.<domain>`, set your mailbox quota in **Admin › Staff**, and create real shared/group accounts.
2. Publish DKIM TXT records from Stalwart into Cloudflare if not already added.
3. Run the pre-launch tests in [Go-Live Guide › Pre-Launch Tests](go-live-guide.md#pre-launch-tests).
4. Delete `infra/setup/export/` and `infra/keycloak/import/company-realm.json` from the server (and `infra/setup/export/` from the laptop).
5. Take a clean VPS snapshot in your provider portal and follow [Monitoring & Daily Checks](../admin-guide/monitoring-and-alerts.md).
