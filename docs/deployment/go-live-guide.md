# Go-Live Guide (Manual Production Deployment)

Complete manual checklist from an empty Ubuntu 24.04 VPS to live corporate email. `<domain>` = your real domain; `<IP>` = VPS public IP.

> **Automated option:** Most of Steps 1–16 are automated by `infra/setup/setup.sh`. See the [Setup Script Manual](setup-script-manual.md) if you prefer the scripted workflow.

---

## Hostnames & Pinned Image Versions

| Hostname | Cloudflare | Serves |
|---|---|---|
| `mail.<domain>` | Proxied (orange) | Web app, JMAP, `admin-api` |
| `auth.<domain>` | Proxied (orange) | Sign-in (Keycloak) |
| `mx.<domain>` | DNS only (grey) | Incoming mail (`25`), mail apps (`465`, `993`), PTR, Stalwart `/admin` (allowed IPs only) |

Pinned versions in `infra/docker-compose.prod.yml` (tag + SHA256 digest): Stalwart `v1`, Keycloak `26.8.2`, Postgres `18`, ClamAV `1.5`, Nginx `1.29-alpine`.

---

## Preparation (Before the VPS)

1. **Export Keycloak realm** (from laptop `infra/`):
   ```bash
   docker compose stop keycloak
   docker compose run --rm --no-deps -v "$PWD":/export keycloak \
     export --realm company --users realm_file --file /export/company-realm-laptop.json
   docker compose start keycloak && sleep 30 && docker compose restart nginx
   python3 scripts/prepare-realm.py company-realm-laptop.json <domain> company-realm.json
   ```
   Confirm last line says `Left-over ... 0`.
2. **Collect:** Cloudflare API token (*Edit zone DNS*, `<domain>` only), office public IP, a **new** Telegram bot token from `@BotFather`, SSH public key (`ssh-keygen -t ed25519`), and a password manager entry.

---

## Server Setup Steps

### 1. VPS Base & Firewall
- Create a `uid 1000` user (`mailadmin`, in `sudo` and `docker` groups), set timezone `Asia/Jakarta`, install `ca-certificates curl git restic dnsutils swaks unattended-upgrades` + official Docker Engine & Compose plugin, and harden SSH (`PasswordAuthentication no`, `PermitRootLogin no`).
- **Cloud Security Group (inbound only; leave `ufw` off):**
  - `22/tcp` from office IP (SSH)
  - `25/tcp` from anywhere (incoming SMTP)
  - `443/tcp` from anywhere (web + IP-restricted `mx.` admin)
  - `465/tcp`, `993/tcp` from anywhere (mail apps)
  - `51820/udp` from office IP (Phase 2 WireGuard)

### 2. Data Disk at `/data`
Format external storage (`mkfs.ext4 -L maildata /dev/vdb`), add `UUID=... /data ext4 defaults,nofail 0 2` to `/etc/fstab`, and run `sudo mount -a`.

### 3. Cloudflare DNS & PTR
| Type | Name | Value | Proxy |
|---|---|---|---|
| `A` | `mail` | `<IP>` | Proxied (orange) |
| `A` | `auth` | `<IP>` | Proxied (orange) |
| `A` | `mx` | `<IP>` | DNS only (grey) |
| `MX` | `@` | `mx.<domain>` priority `10` | — |
| `TXT` | `@` | `v=spf1 mx ~all` | — |
| `TXT` | `_dmarc` | `v=DMARC1; p=none; rua=mailto:postmaster@<domain>` | — |

- Cloudflare **SSL/TLS**: **Full (strict)**, **Always Use HTTPS**, Min TLS 1.2. **WAF**: managed ruleset + rate-limit `/realms/company/login-actions/`.
- **PTR:** Set Reverse DNS = `mx.<domain>` in your VPS provider portal.

### 4. Code, Theme, Web Build & `.env`
1. Clone repo to `~/office-email` and `scp` `office-mail-theme.jar` and `company-realm.json` into `infra/keycloak/` and `infra/keycloak/import/`.
2. Update `frontend/src/config.ts` (`sed -i "s/company\.test/<domain>/g" frontend/src/config.ts`) and build via `./infra/scripts/build-web.sh`.
3. Copy `infra/.env.production.example` → `infra/.env` (`chmod 600`), populate secrets, and **save `.env` in your password manager**.

### 5. Certificates, Allow-List & Server Prep
1. Install `certbot` + `python3-certbot-dns-cloudflare`, save token in `/root/.secrets/cloudflare.ini` (`chmod 600`), issue cert for `mail.<domain>`, `auth.<domain>`, `mx.<domain>`, and add `/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh`.
2. Add your office IP to `infra/nginx/prod/admin-allow.conf`, then run `cd ~/office-email/infra && sudo ./scripts/prepare-server.sh` until it ends with **Ready**.

### 6. Database, Stalwart & Keycloak
1. `docker compose up -d postgres` → verify `stalwart`, `keycloak`, and `mail_archive` databases exist.
2. `docker compose up -d clamav stalwart` → open SSH tunnel (`ssh -L 8080:127.0.0.1:8080 mailadmin@<IP>`) → complete Stalwart wizard (`mx.<domain>`, `<domain>`, Postgres storage).
3. In Stalwart (`https://mx.<domain>/admin`): configure Cloudflare DNS-01 ACME cert for `mx.<domain>`, file logs (`/var/lib/stalwart/logs/`), DNSSEC resolver, size limits (350 MB / 480 MB / JMAP 35 MB / DATA 160 MB), `block-attachments` Sieve script, 30-day auto-expunge, outgoing reports off, API key (`Impersonate` + App passwords → `STALWART_API_KEY`), extra Bad file types, and MTA hook (`http://admin-api:3000/admin-api/mta-hook`, `rcpt+data`, Basic auth, timeout `300000`, temp-fail on error).
4. `docker compose up -d keycloak` → regenerate `mail-admin-api` secret → `.env` `KC_ADMIN_CLIENT_SECRET`, verify roles (`manage-users`, `view-users`, `query-users`, `view-realm`), verify `mail`, `calendars`, `contacts` default scopes on `mail-web`, create `admin@<domain>` and your `mail-super-admin` user.
5. Connect Stalwart OIDC directory (`keycloak`, issuer `https://auth.<domain>/realms/company`, audience `stalwart`, groups `groups`, Allow invalid certs Off) with the emergency key open as safety net, test `https://mx.<domain>/admin`, then close the emergency key.
6. Publish Stalwart's DKIM TXT records in Cloudflare and run `cd ~/office-email/infra && ./scripts/golive-check.sh`.

### 7. Backups & Post-Reboot Boot Order
```bash
cd ~/office-email
for u in office-mail-backup.service office-mail-backup.timer \
         office-mail-backup-check.service office-mail-backup-check.path \
         office-mail-backup-now.path; do
  sed -e "s|__USER__|$USER|" -e "s|__RUNNER__|$PWD/infra/backup/runner.py|" \
      -e "s|__SETTINGS__|$PWD/infra/backup/settings.json|" \
      -e "s|__RUN_NOW__|$PWD/infra/backup/run-now.json|" \
      infra/backup/systemd/$u | sudo tee /etc/systemd/system/$u > /dev/null
done
sed -e "s|__INFRA__|$PWD/infra|" infra/boot/office-mail-boot.service \
  | sudo tee /etc/systemd/system/office-mail-boot.service > /dev/null
sudo systemctl daemon-reload
sudo systemctl enable --now office-mail-backup.timer office-mail-backup-check.path office-mail-backup-now.path
sudo systemctl enable office-mail-boot.service
```

---

## Pre-Launch Tests

| Test | Expected |
|---|---|
| Web app → Gmail | Inbox (not Spam); SPF, DKIM, DMARC = `PASS`; `mail-tester.com` ≥ 9/10 |
| Gmail → your address (with PDF) | Arrives; PDF opens |
| Outsider → restricted team list (`swaks`) | `550 Only company staff can send` |
| EICAR test file from Gmail | Held in **Admin › Quarantine** (delete-only) |
| `.xlsm` attached in web app | Yellow chip → Send for approval → Release delivers |
| Calendar invite between staff & to Gmail | Staff gets custom Calendar email; Gmail gets `.ics` and RSVP updates calendar |
| App password on phone (`mx.<domain>` 993 / 465) | Send & receive work |
| Forgot password + 5 wrong passwords | Reset link arrives; Locked badge + Unlock works |
| **Admin › Archive › Run now** & **Backups › Back up now** | Both succeed; `restic snapshots` shows snapshot |
| `https://mx.<domain>/admin` from mobile data | `403 Forbidden` |

After 2 clean pilot weeks: tighten SPF to `-all`, DMARC to `p=quarantine`, delete `company-realm.json` / `infra/setup/export/`, take a VPS snapshot, and roll out the Office Box (Phase 2).

---

## Quick Troubleshooting

| Problem | Fix |
|---|---|
| Volume device does not exist | `sudo ./scripts/prepare-server.sh` |
| `docker compose` uses laptop file | Add `COMPOSE_FILE=docker-compose.prod.yml` to `infra/.env` |
| Nginx cannot load cert | Verify `sudo ls /etc/letsencrypt/live/<domain>/` |
| Web app *"can't reach server"* (`upstream SSL verify error`) | Complete Stalwart ACME cert for `mx.<domain>` and Reload |
| `403` on `mx./admin` or Keycloak console | Add your IP to `infra/nginx/prod/admin-allow.conf` → `docker compose exec nginx nginx -s reload` |
| `401` / *"Expected audience"* on Staff page | Check `KC_ADMIN_CLIENT_SECRET` + service account roles → `docker compose up -d admin-api` |
| Every visitor counted as one IP | `sudo ./scripts/prepare-server.sh --cf-only` |
| Backup *"permission denied"* on archive | Run server under a `uid 1000` user |
