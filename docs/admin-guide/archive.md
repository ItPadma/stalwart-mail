# Email Archive (`Admin › Archive`)

The archive automatically moves older emails out of active mailboxes into compressed `.eml.gz` files with a fast PostgreSQL search index (`mail_archive`), keeping mailbox storage lean while preserving full search and restore.

---

## How Nightly Archiving Works

Per-email safety order (guarantees no email is ever lost):
1. Write `.eml.gz` file to the active archive location.
2. Read the file back and verify integrity.
3. Insert metadata into the `mail_archive` PostgreSQL search index.
4. Only then delete the email from the mailbox.

- **Skipped automatically:** Trash, Junk, and previously restored emails (`$restored` flag).
- **Schedule:** Runs nightly from the configured start time until `04:30`, or manually via **Run now** (**Stop** halts cleanly after the current email).
- **Backup coordination:** Archive and backups never collide — if a backup is waiting, the archive pauses; while the archive is running, the backup waits.

---

## Searching, Restoring & Exporting

1. Open **Admin › Archive › Search**.
2. Filter by sender, recipient, subject, or date range and open the email.
3. Choose:
   - **Restore:** Returns the email to the person's mailbox and marks it `$restored` so it won't be archived again.
   - **Download `.eml` / Export ZIP:** Download a single `.eml` or export search results as a one-time `.zip`.

---

## Connecting a New Archive Disk or SMB Share *(Super Admin)*

On the server:

```bash
sudo mkdir -p /mnt/archive-disk
sudo blkid                                                                       # find UUID
echo 'UUID=<uuid> /mnt/archive-disk ext4 defaults,nofail 0 2' | sudo tee -a /etc/fstab
sudo mount -a && df -h /mnt/archive-disk
sudo chown -R 1000:1000 /mnt/archive-disk/<folder>                               # admin-api runs as uid 1000
```

Then in **Admin › Archive › Locations › Add**, enter `/mnt/archive-disk/<folder>`.
- Paths must live inside `ARCHIVE_ALLOWED_PATHS` (`/mnt` in production).
- For an **SMB network share**, mount under `/mnt/archive-share` with `cifs`, a `chmod 600` credentials file, and `nofail`. Because `/mnt` is mounted with `rslave`, `admin-api` sees newly mounted disks or shares immediately without a restart.

### Moving Archive to a New Location
1. Add the new location.
2. Click **Copy** from the old location (choose *Replace*, *Keep both*, or *Skip*) and verify **Copy history**.
3. Set the new location as **Active**.
4. Remove the old location only **after** the next backup completes.
