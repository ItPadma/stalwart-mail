# Backups & Office Box (`Admin › Backups`)

Automated, encrypted `restic` backups protect all three databases (`stalwart`, `keycloak`, `mail_archive`), Stalwart mail data & config, `admin-api` data (audit log, sender rules, quarantine, monitoring), and backup settings.

---

## Schedules & Backup Types

- **Periodic backup (every N hours):** Live backup — mail stays online.
- **Nightly backup:** Runs at the scheduled time (e.g. `02:00`), optionally pausing Stalwart & Keycloak for up to a few minutes for a quiet snapshot.
- **Back up now:** Triggered from **Admin › Backups** — starts immediately via `office-mail-backup-now.path`.
- **Full backup *(Super Admin)*:** Pauses Stalwart & Keycloak briefly until done. Always run a Full backup before risky changes or Docker image updates.

> **Important:** Changing the schedule, locations, or lowering a *Saved backups limit* requires Super Admin and ticking *"I understand the consequences."* Lowering a limit permanently deletes older snapshots at the next nightly run.

---

## Troubleshooting Common Backup Alerts

| What you see | What to do |
|---|---|
| **Alert: "backup FAILED"** | Open **Admin › Backups › History**, click the failed row to see the per-location result and log. Fix the cause (disk full, unmounted), then click **Back up now** |
| **⚠ Folder not found** | Disk is unmounted or path is wrong. Run `sudo mount -a` or fix the path. Other locations keep backing up |
| **Report: "NO backups ran"** | Check `systemctl status office-mail-backup.timer`; start with `sudo systemctl enable --now office-mail-backup.timer` |
| **Back up now stays "requested"** | Verify `office-mail-backup-now.path` and `office-mail-backup.timer` are active |

### Inspecting backups manually (on the server)
```bash
set -a; source infra/.env; set +a
restic -r /data/backups/restic-repo snapshots          # list snapshots
restic -r /data/backups/restic-repo check              # verify repo integrity
journalctl -u office-mail-backup.service -n 50 --no-pager
ls infra/backup/logs/                                  # 30 days of daily logs
```

---

## Office Box (Append-Only Second Copy)

An Office Box is a dedicated office PC running `rest-server --append-only` over WireGuard. The VPS can only **add** backups there (ransomware on the VPS cannot delete them), while `infra/office-box/cleanup.py` on the office PC prunes old snapshots using the keep rules from **Admin › Backups**.

*(For full WireGuard + ZFS architecture, see the [Immutable Backup Server Guide](../deployment/immutable-backup-server.md).)*

### Connecting an Office Box (Phase 2)
1. Prepare Ubuntu LTS + `restic` + `rest-server --append-only` + WireGuard on the office PC.
2. Create a `rest-server` login (`docker exec -it rest_server create_user <user>`). Add matching `OFFICEBOX_<n>_USER`, `OFFICEBOX_<n>_PASSWORD`, and random `OFFICEBOX_<n>_TOKEN` (`openssl rand -hex 32`) to the mail server's `infra/.env` (unnumbered `OFFICEBOX_*` = set 1).
3. On the office PC, copy `infra/office-box/cleanup.py` and `infra/backup/runner.py` to `/opt/office-mail-cleanup/`. Create `cleanup.env` from `cleanup.env.example` (`chmod 600`, this box's `OFFICEBOX_<n>_TOKEN`, `RESTIC_PASSWORD`, `REPO_ROOT=/srv/restic`). With one ZFS pool per repo: `ln -s /mnt/disk-<repo> /srv/restic/<repo>`.
4. Install `office-mail-cleanup.service` and `.timer` into `/etc/systemd/system/` matching the cleanup time in **Admin › Backups**, then `sudo systemctl daemon-reload && sudo systemctl enable --now office-mail-cleanup.timer`.
5. Test: `sudo /opt/office-mail-cleanup/cleanup.py --now` → report appears in **Admin › Backups** within a minute.
6. Add the location in **Admin › Backups** (type **Office box**, pick its Login set, address `https://<office-wg-ip>:8000/<repo>`, cleanup time).

---

## Replaced Backup Disk (Backup Set Lock)

Each location remembers its restic repository ID in `infra/backup/repo-ids.json`. If a disk is unmounted or swapped, backups stop with *"Backups not found … check now"* instead of silently starting a blank repo.

- **If the disk was just unmounted:** mount it (`sudo mount -a`) — nothing else needed.
- **If the disk was replaced on purpose (old backup set is gone for good):** clear the old ID on the mail server so the next backup initializes a fresh set:
  ```bash
  cd ~/office-email
  grep -o '"[a-z0-9-]*": {' infra/backup/repo-ids.json
  python3 -c "import json;p='infra/backup/repo-ids.json';d=json.load(open(p));d.pop('<location-id>',None);json.dump(d,open(p,'w'),indent=2)"
  ```

For restore procedures, see [Restore & Recovery](../deployment/restore-and-recovery.md).
