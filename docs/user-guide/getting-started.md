# Getting Started & Account Security

A quick guide for staff signing in for the first time, setting up password recovery, and connecting phone or desktop mail apps.

---

## 1. First Sign-In

1. Open your company webmail address (`https://mail.<domain>`).
2. Enter your **username** (or work email) and the **temporary password** given to you by IT.
3. On your first sign-in, you will be asked to create a new personal password.
4. Once inside your Inbox, a pop-up will ask you to set a **Recovery email** (a personal email such as Gmail) so you can reset your own password if you ever forget it.

---

## 2. Forgot Password & Locked Accounts

### Resetting your own password
1. On the sign-in screen, click **Forgot password?**.
2. Enter your username or work email address.
3. A one-time reset link (valid for **30 minutes**) is sent to your personal recovery email.
4. Open the link and set a new password.

> If you haven't set a recovery email yet, ask IT / Helpdesk to issue a temporary password.

### Account locked after failed sign-ins
- After **5 wrong passwords**, your account is temporarily locked (15 minutes) to protect it from guessing attacks.
- You can either wait for the lockout to expire, reset your password via **Forgot password?**, or ask IT / Helpdesk to click **Unlock sign-in**.

---

## 3. Account & Security Settings

Click your profile menu (top-right / sidebar) and open **Account & security** to manage:
- **Recovery email:** Add or update your personal recovery address (cannot be a work email on the same domain).
- **Time zone:** Set your real working time zone (used in your Calendar and meeting invitation emails).
- **App passwords:** Generate passwords for mobile mail apps or Outlook.

---

## 4. Using Mail on Your Phone or Outlook (App Passwords)

Mail apps on phones and desktop clients (Apple Mail, Thunderbird, Outlook) do not use your regular web password. Instead, create an **App password**:

1. Open **Account & security › App passwords**.
2. Click **Create app password**, give it a name (e.g. *"My iPhone"* or *"Outlook laptop"*), and copy the password shown (**it is shown only once**). You can have up to **5 app passwords** at a time.
3. Configure your mail app with the server settings shown on that page:

| Setting | Value |
|---|---|
| **Incoming mail (IMAP)** | `mx.<domain>`, port **993**, SSL/TLS |
| **Outgoing mail (SMTP)** | `mx.<domain>`, port **465**, SSL/TLS |
| **Username** | Your full work email (`name@<domain>`) |
| **Password** | The App password you just created |

If you lose your phone, open **Account & security › App passwords** and delete that device's app password immediately.
