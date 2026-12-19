# Restore, Lockout Recovery & Updates

Operational procedures for daily Docker management, restoring from `restic` backups, recovering from lockouts with Stalwart's emergency key, and safely applying updates.

### Golden Rules
1. Take a **Full backup** before any risky change or image update.
2. Open the emergency key before changing login settings, and close it afterwards.
3. After stopping or restarting Stalwart or Keycloak, run `docker compose restart nginx` (otherwise `502`).
4. **Never run `docker compose down -v`** except during a full restore on a broken/new server.

---

## Daily Server Commands (`cd ~/office-email/infra`)

| Task | Command |
|---|---|
| Status | `docker compose ps` |
| Start / Stop (data kept) | `docker compose up -d` / `docker compose stop` |
| Restart one service | `docker compose restart stalwart && docker compose restart nginx` |
| Apply `.env` / compose changes | `docker compose up -d && docker compose restart nginx` |
| Reload Nginx safely | `docker compose exec nginx nginx -t && docker compose restart nginx` |
| Post-reboot boot order | Handled automatically by `office-mail-boot.service` (`systemctl status office-mail-boot.service`) |
| Disk usage | `docker system df` and `df -h` |

---

## Restoring from Backups (`restic`)

Load passwords and list snapshots (`cd ~/office-email/infra`):

```bash
set -a; source .env; set +a
restic snapshots --repo /data/backups/restic-repo
```

> **Important:** `infra/.env` must have the **exact same passwords** as when the backup was created. Prefer `nightly` (paused) or `full` snapshots.

### Option A: Stalwart Only (Bad Setting / Lockout)
Keycloak and its users stay untouched:

```bash
docker compose stop stalwart
restic restore <snapshot-id> --repo /data/backups/restic-repo --target /tmp/restore-test
R=/tmp/restore-test${BACKUP_STAGING_DIR:-/data/backups/staging}
docker compose exec -T postgres pg_restore -U stalwart -d stalwart --clean --if-exists < "$R/stalwart-db.dump"
docker run --rm -v infra_stalwart-data:/data -v "$R":/backup alpine sh -c "find /data -mindepth 1 -delete && tar xzf /backup/stalwart-data.tar.gz -C /data"
docker run --rm -v infra_stalwart-etc:/data -v "$R":/backup alpine sh -c "find /data -mindepth 1 -delete && tar xzf /backup/stalwart-etc.tar.gz -C /data"
docker compose start stalwart
docker compose restart nginx
rm -rf /tmp/restore-test
```

### Option B: Full Server Restore (Broken or New Server)
Restores mail, Stalwart config, Keycloak users, `admin-api` data, and the `mail_archive` index:

```bash
docker compose down -v   # ONLY on the broken/new server
restic restore <snapshot-id> --repo /data/backups/restic-repo --target /tmp/restore-test
R=/tmp/restore-test${BACKUP_STAGING_DIR:-/data/backups/staging}
docker compose create
docker run --rm -v infra_stalwart-data:/data -v "$R":/backup alpine tar xzf /backup/stalwart-data.tar.gz -C /data
docker run --rm -v infra_stalwart-etc:/data -v "$R":/backup alpine tar xzf /backup/stalwart-etc.tar.gz -C /data
docker run --rm -v infra_admin-audit:/data -v "$R":/backup alpine tar xzf /backup/admin-api-data.tar.gz -C /data
cp "$R/backup-settings.json" ./backup/settings.json 2>/dev/null || true
docker compose start postgres
# Ensure keycloak and mail_archive databases exist:
docker compose exec postgres psql -U stalwart -d postgres -c "CREATE USER keycloak WITH PASSWORD '$KEYCLOAK_DB_PASSWORD';" || true
docker compose exec postgres psql -U stalwart -d postgres -c "CREATE DATABASE keycloak OWNER keycloak;" || true
docker compose exec postgres psql -U stalwart -d postgres -c "CREATE USER mail_archive WITH PASSWORD '$ARCHIVE_DB_PASSWORD';" || true
docker compose exec postgres psql -U stalwart -d postgres -c "CREATE DATABASE mail_archive OWNER mail_archive;" || true
docker compose exec -T postgres pg_restore -U stalwart -d stalwart --clean --if-exists < "$R/stalwart-db.dump"
docker compose exec -T postgres pg_restore -U stalwart -d keycloak --clean --if-exists < "$R/keycloak-db.dump"
[ -f "$R/archive-db.dump" ] && docker compose exec -T postgres pg_restore -U stalwart -d mail_archive --clean --if-exists < "$R/archive-db.dump"
docker compose up -d
docker compose restart nginx
rm -rf /tmp/restore-test
```

### Restoring from the Office Box (when VPS copy is lost)
```bash
set -a; source infra/.env; set +a
export RESTIC_REST_USERNAME="$OFFICEBOX_USER"
export RESTIC_REST_PASSWORD="$OFFICEBOX_PASSWORD"
R=rest:https://<office-wg-ip>:8000/<repo>
restic -r "$R" snapshots
```
Then run Option A or B using `--repo "$R"` (or directly on the office PC with `restic -r /srv/restic/<repo>`).

---

## Emergency Key & Lockout Recovery

### Stalwart Emergency Key (Mail Server Panel)
1. Ensure `STALWART_RECOVERY_PASSWORD` is set in `infra/.env`.
2. Uncomment under `stalwart:` in `infra/docker-compose.prod.yml`:
   ```yaml
   environment:
     STALWART_RECOVERY_ADMIN: admin:${STALWART_RECOVERY_PASSWORD}
   ```
3. `docker compose up -d stalwart && docker compose restart nginx`.
4. Log in at `https://mx.<domain>/admin` (or via SSH tunnel `http://127.0.0.1:8080/admin`) with `admin` (no domain) + `STALWART_RECOVERY_PASSWORD`.
5. **Close afterwards:** comment out the two lines → `docker compose up -d stalwart && docker compose restart nginx`.

### Keycloak Admin Password Recovery (Master & Staff Passwords)
Use this if you forget the Keycloak master admin password (or all web-app Super Admin passwords):
1. On the server (`cd ~/office-email/infra`), create a temporary bootstrap admin:
   ```bash
   docker compose exec -it keycloak /opt/keycloak/bin/kc.sh bootstrap-admin user
   ```
2. Sign in at `https://auth.<domain>/admin` (from an allowed office IP) using that temporary username and password.
3. Reset your main admin password (**Users → Credentials → Reset password** in `master` or `company` realm).
4. **Clean up:** delete the temporary bootstrap admin user in Keycloak (**`master` realm → Users**).

### Offline Emergency Kit (Keep Off the VPS)
Save a copy of these 4 items in a password manager (e.g., Bitwarden) and an encrypted USB in the office safe — **never only on the VPS**:
1. `infra/.env` (database, Keycloak, Stalwart, and Office Box secrets)
2. Your **Restic repository password** (required to unlock encrypted backups)
3. Your **Keycloak master admin** username & password
4. Your **Cloudflare** login (with 2FA enabled)

| Lockout situation | Fix |
|---|---|
| Keycloak down, need Stalwart admin | Open Stalwart emergency key, repair, close it |
| Forgot staff/admin password | Reset in **Admin › Staff** or Keycloak (`company` realm) |
| Forgot Keycloak master admin password | Run `kc.sh bootstrap-admin user`, reset, then delete temp user |
| Keycloak fails **and** key says *"Unknown client id"* | Run Option A (Stalwart-only restore) |

---

## Monthly Update Routine

1. Check release notes for Stalwart, Keycloak, and PostgreSQL (minor Postgres updates only; major versions need dump/restore).
2. Run a **Full backup** in **Admin › Backups**.
3. **App code updates:** test on laptop → commit & push → on server `git pull`, `./infra/scripts/build-web.sh` (web app), and/or `docker compose up -d --build admin-api`.
4. **Docker image updates:** test on laptop → update tag + digest in `infra/docker-compose.prod.yml` → `docker compose pull && docker compose up -d && docker compose restart nginx`.
5. **Ubuntu updates:** `sudo apt update && sudo apt upgrade` (reboot if required).
