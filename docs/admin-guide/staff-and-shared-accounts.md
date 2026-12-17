# Staff, Shared Mailboxes & Group Accounts

All routine account management is done in **Admin › Staff** and **Admin › Shared & group accounts**. Every action asks for confirmation and is recorded in the [Audit log](audit-log-and-holidays.md).

---

## Staff Accounts (`Admin › Staff`)

| Task | Where | Notes |
|---|---|---|
| **Add new staff** | **Add staff** | Creates both Keycloak user and Stalwart mailbox. Give the temporary password in person; they must change it on first sign-in |
| **Reset password** | `⋮ › Reset password` | Generates a temporary password (Helpdesk can do this too) |
| **Unlock sign-in** | `⋮ › Unlock sign-in` | Clears a brute-force lock (shown as a **Locked** badge after 5 failed attempts) |
| **Suspend (temporary block)** | `⋮ › Suspend` | Blocks sign-in and revokes app passwords while mail keeps arriving; use **Unsuspend** to undo |
| **Change mailbox size** | `⋮ › Change mailbox size` | Active staff only; sizes that would leave the mailbox ≥ 90% full are disabled |
| **Change role** | `⋮ › Role` | Assigns one role from allowed levels and signs the user out |
| **Manage app passwords** | `⋮ › App passwords` | View or revoke a user's mobile/Outlook app passwords |
| **Deactivate (leaver)** | `⋮ › Deactivate` | Keeps existing mailbox as an archive (`left-<user>`); new incoming mail bounces; revokes app passwords and removes them from all shared mailboxes/team groups (requires confirmation checkbox) |
| **Export mailbox** *(Super Admin)* | `⋮ › Export mailbox` | Generates a one-time `.zip` download of `.eml` files with all attachments; hand only to the authorized manager and delete afterwards |
| **Reactivate leaver** | `⋮ › Reactivate` | Issues a new temporary password; mail sent while deactivated is lost |

---

## Shared Mailboxes (`Admin › Shared & group accounts › Shared accounts`)

Shared mailboxes (e.g. `sales@<domain>`) give a team a shared Inbox, Sent folder, and optional Team Calendar.

| Task | Steps |
|---|---|
| **Create shared mailbox** | **New shared account** → add members (members see it in their sidebar after next sign-in) |
| **Add / remove members** | Open **Members** → add or remove staff. If a removed member still sees it, remove them again and ask them to reload (clears within 5 minutes) |
| **Team calendar toggle** | Switch the shared account's Team Calendar on or off |
| **Change size** | `⋮ › Change size` (same 90% safety rule) |
| **Export or delete** *(Super Admin)* | Always **Export** before **Delete** — deleting permanently removes all mail in the shared mailbox |

---

## Group Accounts & Sender Rules (`… › Group accounts`)

Group accounts (mailing lists such as `all-staff@<domain>`) forward mail to a list of recipients and enforce **Who can send** rules via the Stalwart MTA hook:
1. Click **New group account**, then open **Manage**.
2. Add **Members** (company `@<domain>` addresses only, or click **Add all active staff**).
3. Set **Who can send**: choose specific approved senders or toggle *"Everyone can send"*.
4. Unauthorized senders (including outsiders) are rejected with `550 Only company staff can send` or *"You can't send to X. Please contact your administrator."*
