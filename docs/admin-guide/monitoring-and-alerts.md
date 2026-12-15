# Monitoring, Alerts & Daily Checks (`Admin › Monitoring`)

`admin-api` checks container health, disk space, memory, ClamAV, quarantine, archive, and backups every minute and sends alerts to approved Telegram users/groups (retrying 3 times at `5 s`, `30 s`, `2 min` on network errors).

---

## 2-Minute Morning Check

Every morning, verify these five items:
1. The **07:00 daily report** arrived.
2. **Telegram group:** no unresolved overnight alerts.
3. **Admin › Backups › History:** recent runs are green (`⚠` amber means the mail backup succeeded but the archive backup had a problem).
4. **Admin › Archive:** Last run shows **Done**.
5. **Admin › Backups › Office box:** last cleanup status is **OK**.

---

## Setting Up Telegram Alerts *(Super Admin)*

1. Create a dedicated bot with `@BotFather` (`/newbot`) and set `TELEGRAM_BOT_TOKEN` in `infra/.env` (never share one bot token between two servers).
2. Each admin or ops group sends `/start` to the bot.
3. Open **Admin › Monitoring › Waiting**, approve each recipient, tick which alerts they should receive, and click **Send test**.

Disks shown in production: **Mail data**, **Backups**, **Archive**, and **System disk**.

---

## What Each Alert Means & How to Respond

| Alert | Meaning | What to do |
|---|---|---|
| **Server health** (containers, disk, memory) | A container is down, or disk/RAM is running low | Run `docker compose ps` and `df -h /data`; inspect old backups and archive usage |
| **Backup failed** | A backup run did not finish | Open the run in **Admin › Backups › History**, fix the cause (disk full / unmounted), click **Back up now** |
| **Backup warning** | Mail backup succeeded, archive backup failed | Open the run — usually an archive disk/share is offline or unreadable |
| **Archive** | Nightly archive stopped with an error | Check **Admin › Archive › Last run**, verify the disk is mounted & writable, click **Run now** |
| **Office box** | Unreachable, cleanup failed, or no report 1 h after cleanup time | Verify office PC is on and WireGuard is up; on the office PC run `sudo systemctl status office-mail-cleanup` and `journalctl -u office-mail-cleanup -n 50` |
| **ClamAV / quarantine** | Antivirus unhealthy or quarantine growing | Run `docker compose ps clamav` / `docker compose restart clamav`; review **Admin › Quarantine** |
