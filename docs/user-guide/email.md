# Email Guide (Read, Send, Attachments & Shared Mailboxes)

How to use webmail day to day, what happens when you send attachments, and how shared team mailboxes work.

---

## 1. Reading, Searching & Organizing Mail

- **Folders:** Your sidebar lists standard folders (**Inbox**, **Drafts**, **Sent**, **Archive**, **Junk**, **Trash**) plus any custom folders.
- **Search:** Use the search bar at the top to search by sender, subject, or message text.
- **Trash retention:** Deleted emails in Trash are automatically purged after **30 days**.
- **Storage meter:** The bottom of the sidebar shows how much of your mailbox storage is used. Ask IT if you are approaching 90% and need more space.

---

## 2. How to Send an Email

1. Click **Compose** in the sidebar.
2. Fill in **To** (and optional **Cc** / **Bcc**), **Subject**, and your message.
3. Attach files if needed (up to **35 MB per file**).
4. Click **Send** (or leave it — drafts are saved automatically).

### What happens behind the scenes when you send

```mermaid
flowchart LR
    A["Attach file"] --> B["Antivirus & type check"]
    B -->|Clean| C["Click Send"]
    B -->|Risky type e.g. .xlsm| D["Yellow chip: held for admin approval"]
    B -->|Virus detected| E["Blocked immediately"]
    C --> F["Group sender rule check"]
    F -->|Allowed| G["Delivered"]
    F -->|Restricted group| H["Refused: You can't send to X"]
```

- **Group sender rules:** Some team mailing lists (e.g. `all-staff@<domain>`) only allow approved senders. If you aren't permitted to send to a group, you will see a clear warning before or upon sending.
- **Refused recipients:** If any recipient address is rejected, the app reports which recipient was refused instead of silently showing *"Sent"*.

---

## 3. Attachments: Virus Scan & Held File Types

Every attachment you upload or receive is scanned automatically by **ClamAV** and checked against the company file-type policy:

| File status | What you see | What happens |
|---|---|---|
| **Clean** (e.g. PDF, DOCX, XLSX, PNG, JPG) | Normal attachment chip | Sent or delivered immediately |
| **Held / Risky type** (e.g. `.xlsm`, `.docm`, `.pptm`, encrypted ZIP, or too large to scan) | Yellow chip (*waiting for approval*) | Held safely in **Admin › Quarantine** until an IT admin reviews and releases it |
| **Virus detected** | Blocked / refused | Outgoing upload is refused right away; incoming viruses are quarantined and can only be deleted by IT |

---

## 4. Shared Mailboxes (e.g. `sales@`)

If you are a member of a shared team mailbox:
- It appears in your **sidebar** below your personal folders (visible after your next sign-in once IT adds you).
- Click the shared mailbox to view its Inbox, Sent folder, and reply on behalf of the team.
- All team members see the same messages and replies.
