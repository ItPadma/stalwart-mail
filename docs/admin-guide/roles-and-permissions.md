# Roles & Permissions

Access to the **Admin** section is controlled by five Keycloak realm roles. Each user holds at most **one** admin role (staff without any admin role only see Mail, Calendar, and Account & security).

Both the web app (`useRoles`) and `admin-api` enforce these permissions on every request.

---

## Permission Matrix

| Role | Staff | Shared & group | Quarantine | Archive | Backups | Monitoring | Holidays | Audit log |
|---|---|---|---|---|---|---|---|---|
| **`mail-super-admin`** | All (incl. export) | All (incl. export & delete) | All | All (incl. settings & locations) | All (schedule, locations, Full backup) | All (incl. Telegram recipients & alerts) | All | Yes |
| **`mail-admin`** | All except export | All except export & delete | All | Search, restore, export, run/stop | View, Back up now | View | All | No |
| **`mail-helpdesk`** | View, reset password, unlock | View | View | No | No | No | View | No |
| **`mail-monitoring`** | No | No | No | No | No | View | No | No |
| **`mail-auditor`** | No | No | No | No | No | No | No | Yes (read-only) |

---

## Role Hierarchy (Who Can Manage Whom)

Role levels prevent lower-level admins from modifying higher-level accounts:

| Level | Roles |
|---|---|
| **3** | `mail-super-admin` |
| **2** | `mail-admin` |
| **1** | `mail-helpdesk`, `mail-monitoring`, `mail-auditor` |
| **0** | Regular staff (no admin role) |

- **Visibility (`canManage`):** The **Admin › Staff** page only shows people at a lower level than yours, plus yourself (Super Admins can also manage other Super Admins).
- **Assigning roles (`canGive`):** You can only assign roles strictly below your level (Super Admins can also assign `mail-super-admin`). Changing someone's role signs them out immediately so the new permissions take effect.
