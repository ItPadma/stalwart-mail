# Quarantine & Email Security

How incoming and outgoing messages are scanned for viruses and risky attachments, and how admins review or release held mail.

---

## Daily Quarantine Review (`Admin › Quarantine`)

The sidebar badge shows how many messages are currently held.

| Held reason | Allowed actions | Guidance |
|---|---|---|
| **Risky file type** (e.g. `.xlsm`, `.docm`, `.pptm`, encrypted archive, or too large to scan) | **Preview**, **Release**, **Delete** | Confirm with the sender (e.g. by phone) that the file is genuine before clicking **Release** |
| **Virus detected (ClamAV)** | **Delete only** | Viruses can never be released |

- **Releasing a message:** Open **Preview**, verify the sender and attachment, tick *"I understand the consequences"*, and click **Release**. `admin-api` adds a tamper-proof HMAC header (`X-Office-Release`) and delivers or submits the message as the original user.
- **Automatic cleanup:** Items older than **30 days** are automatically purged every hour.

---

## Antivirus Health (ClamAV)

If ClamAV stops answering, Stalwart automatically temp-fails mail (*"try again later"*) so **no email arrives unscanned**.

To check or recover ClamAV on the server (`cd ~/office-email/infra`):

```bash
docker compose ps clamav                                        # should show (healthy)
docker compose logs --tail 20 clamav | grep -i -E "update|error"
docker compose restart clamav                                   # wait for (healthy)
```

For scan or sender-rule errors, check `docker compose logs --tail 40 admin-api` (a Keycloak `403` means the `view-realm` role is missing on `mail-admin-api`).

---

## Brute-Force & Sign-In Protection

- Keycloak locks an account temporarily after **5 wrong passwords** (15-minute lockout).
- Locked users appear with a **Locked** badge in **Admin › Staff**, where Admins and Helpdesk can click **Unlock sign-in**.
- Forgot-password requests are rate-limited to **3/hour per user**, **30/hour per IP**, and **10/min** at Nginx (`pw_public`).
