# Audit Log & Holidays

Two quick reference guides for **Admin › Audit log** and **Admin › Holidays**.

---

## Audit Log (`Admin › Audit log`)

Available to **`mail-super-admin`** and **`mail-auditor`** (read-only).

Every admin action and every automatic security/quarantine event is written to `/data/audit.log` (one JSON line per entry) with a plain-English description.

### How to review & export
1. Filter by **Area** (Staff, Shared & group accounts, Quarantine & virus scan, Backups, Archive, Monitoring, Calendar), **Result** (*Success* or *Failed*), **Date range**, or search by name/target.
2. Click any row to inspect the full details.
3. Click **Download CSV** to export every matching entry (for example, for monthly compliance reviews).

---

## Holidays & Cuti Bersama (`Admin › Holidays`)

Available to **`mail-super-admin`** and **`mail-admin`** to edit (and **`mail-helpdesk`** to view).

1. Select the **Year** (e.g. `2026`, `2027`).
2. Add **National holidays** (shown on every staff member's calendar).
3. Add **Cuti bersama** entries and choose whether each applies to **Everyone** or only selected **Teams / People** (with a toggle for whether the company follows that date).
4. Click **Save** — changes appear immediately on staff calendars.
