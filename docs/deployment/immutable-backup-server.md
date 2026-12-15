# Immutable Backup Server Guide (`restic` + `rest-server`)

Company-wide architecture for a dedicated, ransomware-resistant backup server shared across infrastructure (Office Email VPS, HRIS, other Docker apps, and office PCs).

> **Office Email integration:** Office Email's `infra/backup/runner.py` pushes encrypted backups over WireGuard, and `infra/office-box/cleanup.py` prunes old snapshots on the backup server using keep rules from **Admin › Backups**. See [Backups & Office Box](../admin-guide/backups-and-office-box.md) for the Office Email wiring.

---

## The Six Protection Layers

| Layer | What it does | Where it runs | Stops |
|---|---|---|---|
| 1. `restic` client | Encrypts and pushes backups | Each app server / PC | Outsiders reading data |
| 2. WireGuard VPN | Private tunnel; only public port (`51820/udp`) | Both sides | Network scans, sniffing |
| 3. `rest-server --append-only` | Accepts new data, refuses delete/overwrite (`403`) | Backup server (Docker) | Ransomware on an app server |
| 4. ZFS snapshots | Hourly read-only copies of backup disks (`168` = 7 days) | Backup server disks | Abuse of `rest-server` account |
| 5. Server isolation | Firewall, own passwords, no domain join, SSH key only | Backup server | Attackers getting root |
| 6. Offsite Object Lock | S3 bucket with Compliance Mode retention (true WORM) | Cloud bucket (optional) | Backup server hacked, burned, or stolen |

Each app gets its own `rest-server` login and isolated repository (`--private-repos`), so a stolen client password cannot touch other apps and cannot delete or overwrite existing snapshots.

```mermaid
flowchart TD
    Email["Email VPS (10.99.0.2 · port 8000)"] --> WG["WireGuard · UDP 51820 (only public door)"]
    HRIS["HRIS server (10.99.0.3 · port 8000)"] --> WG
    Admin["Admin laptop (10.99.0.10 · SSH)"] --> WG
    WG --> RestServer["rest-server (10.99.0.1:8000 · --append-only --private-repos)"]
    WG --> SSH["SSH (10.99.0.1 · key only, no root)"]
    RestServer --> ZFSEmail["ZFS pool: email (hourly snapshots)"]
    RestServer --> ZFSHRIS["ZFS pool: hris (hourly snapshots)"]
    ZFSEmail -.->|optional nightly copy| S3["Offsite S3 Object Lock (true WORM)"]
    ZFSHRIS -.->|optional nightly copy| S3
```

---

## Backup Server Setup (Ubuntu Server LTS)

1. Install packages + official Docker Engine & Compose plugin:
   ```bash
   sudo apt update && sudo apt install -y zfsutils-linux restic wireguard ufw
   ```
2. Create one ZFS pool per app using `/dev/disk/by-id/...` (never `/dev/sdX`; use `mirror` with 2 disks for redundancy):
   ```bash
   sudo zpool create -m /mnt/disk-hris hris /dev/disk/by-id/<disk-1-id>
   sudo zpool create -m /mnt/disk-email email /dev/disk/by-id/<disk-2-id>
   sudo mkdir -p /backup/base
   ```
3. Lock each empty mount folder once so a missing disk fails safely instead of writing to the OS disk:
   ```bash
   sudo zpool export email && sudo chattr +i /mnt/disk-email && sudo zpool import email
   ```
4. Create `/opt/rest-server/compose.yaml` (bound strictly to `10.99.0.1:8000`, never `8000:8000`):
   ```yaml
   services:
     rest-server:
       image: restic/rest-server:latest
       container_name: rest_server
       restart: unless-stopped
       ports:
         - "10.99.0.1:8000:8000"
       volumes:
         - /backup/base:/data
         - /mnt/disk-hris:/data/hris
         - /mnt/disk-email:/data/email
       environment:
         OPTIONS: "--append-only --private-repos"
   ```
5. Start after WireGuard is up, then create one login per app:
   ```bash
   cd /opt/rest-server && sudo docker compose up -d
   sudo docker exec -it rest_server create_user hris
   sudo docker exec -it rest_server create_user email
   ```

---

## WireGuard, Firewall & SSH Hardening

- **Tunnel IPs:** Backup server `10.99.0.1`, Email VPS `10.99.0.2`, HRIS `10.99.0.3`, Admin laptop `10.99.0.10`.
- **Variant A (VPS/Colo with public IP):** Clients dial into `<BACKUP-PUBLIC-IP>:51820` (`PersistentKeepalive = 25`).
- **Variant B (Local office PC behind router):** Office PC dials out to `<EMAIL-VPS-PUBLIC-IP>:51820`; LAN peers connect to `<BACKUP-SERVER-LAN-IP>:51820`.
- **Firewall (`ufw` on backup server):** Default deny incoming & outgoing; allow `51820/udp`, allow `8000/tcp` on `wg0` from `10.99.0.2` and `10.99.0.3`, allow `22/tcp` on `wg0` from `10.99.0.10`, allow outbound `53` and `80,443/tcp`.
- **SSH (`/etc/ssh/sshd_config`):** `ListenAddress 10.99.0.1`, `PasswordAuthentication no`, `PermitRootLogin no`. Add `After=wg-quick@wg0.service` to both `ssh` and `docker` systemd drop-ins so both start after WireGuard on reboot.

---

## ZFS Snapshots, Pruning & Disk Maintenance

### Hourly ZFS snapshots (`/root/zfs-snap.sh`, cron `0 * * * *`)
```bash
#!/bin/bash
set -euo pipefail
NOW=$(date +%F-%H%M)
for POOL in hris email; do
  zfs snapshot "$POOL@auto-$NOW"
  zfs list -H -t snapshot -o name -s creation "$POOL" | grep '@auto-' | head -n -168 | xargs -r -n1 zfs destroy
done
```

### Pruning & Incident Rollback
- **Office Email repo:** Pruned by `infra/office-box/cleanup.py` (symlink `/mnt/disk-email` → `/srv/restic/email`).
- **Other repos:** Pruned via root crontab (`restic -r /mnt/disk-hris forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune`).
- **Rollback after incident:** Browse `/mnt/disk-email/.zfs/snapshot/<name>/` read-only first, then `zfs rollback -r email@auto-YYYY-MM-DD-HHMM`.

### ZFS Disk Rules (Always in This Order)
- **Remove a disk:** `docker compose stop` (in `/opt/rest-server`) → `zpool export <pool>`.
- **Re-insert a disk:** `zpool import <pool>` → `docker compose start` (Docker does not see a remounted pool automatically).
- **Replace a dead mirror disk:** `zpool offline <pool> <old>` → `zpool replace <pool> <old> /dev/disk/by-id/<new>`.
- **Cap ZFS RAM on small machines:** `options zfs zfs_arc_max=268435456` in `/etc/modprobe.d/zfs.conf` (256 MB).

---

## Optional Offsite Copy (S3 Object Lock)

For true WORM protection against theft, fire, or backup-server compromise:
1. Create an S3 bucket (Backblaze B2, Wasabi, or AWS S3) with **Object Lock (Compliance Mode)** enabled at creation (e.g. 30-day default retention).
2. Initialize and copy nightly from the backup server:
   ```bash
   restic init --copy-chunker-params --from-repo /mnt/disk-email --from-password-file /root/pass-disk-email
   restic copy --from-repo /mnt/disk-email --from-password-file /root/pass-disk-email
   ```
3. Prune monthly; locked objects remain protected until their retention date expires.
