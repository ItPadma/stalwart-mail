# Security Checks & Verification Guide

This guide explains every automated and manual security check configured for **Office Email**, so any developer or IT admin on the team can verify the platform before releasing or after making changes.

> **Important:** Only run active or passive web scans against **your own local lab, staging, or production servers** that you own and are authorized to test.

---

## 1. Automated CI Security Checks (GitHub Actions & Dependabot)

Every push to `master`, every pull request, and a weekly Monday schedule automatically run [`.github/workflows/security.yml`](../../.github/workflows/security.yml) with 4 jobs:

| Job | Tool | What it checks |
|---|---|---|
| **Secret scan** | `gitleaks` | Ensures no passwords, API keys, tokens, or private keys were accidentally committed |
| **Dependency audit** | `npm audit` | Checks `admin-api` and `frontend` production dependencies for known High/Critical CVEs |
| **Repo & config scan** | `Trivy (fs)` | Scans repository dependencies and Docker/infra configuration for High/Critical issues |
| **Docker image scan** | `Trivy (image)` | Builds the `admin-api` Docker image and scans both Alpine OS packages and Node runtime files |

Additionally, [`.github/dependabot.yml`](../../.github/dependabot.yml) automatically opens weekly pull requests for `admin-api`, `frontend`, and GitHub Actions updates (grouping minor/patch updates to reduce PR noise).

### Running the CI checks locally before pushing

```bash
# 1. Production dependency audit
cd admin-api && npm audit --omit=dev --audit-level=high
cd ../frontend && npm audit --omit=dev --audit-level=high

# 2. Build & type-check
cd ../admin-api && npx tsc --noEmit && npm run build
cd ../frontend && npm run lint && npm run build

# 3. Trivy repo scan (requires Docker)
cd ..
docker run --rm -v "$PWD:/src:ro" aquasec/trivy:latest fs /src \
  --severity HIGH,CRITICAL --ignore-unfixed \
  --skip-files /src/frontend/package-lock.json \
  --skip-files /src/keycloak-theme/package-lock.json \
  --exit-code 1
```

---

## 2. Authorization & Role Checks (`infra/scripts/authz-test.sh`)

[`infra/scripts/authz-test.sh`](../../infra/scripts/authz-test.sh) verifies that:
* Public health endpoint responds `200`
* Internal `/admin-api/mta-hook` is blocked externally (`404`)
* All protected admin endpoints reject missing or invalid tokens (`401`)
* Normal staff accounts receive `403 Forbidden` on every admin endpoint

### Step A — Run unauthenticated & invalid-token checks

Run from the repository root (replace `mail.company.test` with your staging/production host if testing live):

```bash
BASE=https://mail.company.test ./infra/scripts/authz-test.sh
```

### Step B — Include normal-staff `403 Forbidden` & JMAP IDOR checks

1. Open the web app in a browser and sign in as a **normal staff user** (no admin/helpdesk/auditor role).
2. Open **DevTools (`F12`) → Network**, click any request to `/admin-api/...` or `/jmap/`, and copy the JWT after `Authorization: Bearer ` in **Request Headers**.
3. *(Optional)* Find which Stalwart `accountId`s belong to this user so you can pick a different ID for the cross-account IDOR check:

```bash
curl -sk -H "Authorization: Bearer <paste-jwt-here>" https://mail.company.test/jmap/session \
  | grep -oE '"[a-z0-9]+":\{"name":"[^"]+"'
```

4. Run the script with `USER_TOKEN` (and `OTHER_ACCOUNT_ID` set to any ID **not** printed above). Keycloak access tokens expire in ~5 minutes, so run it right away:

```bash
BASE=https://mail.company.test USER_TOKEN="<paste-jwt-here>" OTHER_ACCOUNT_ID="d" ./infra/scripts/authz-test.sh
```

**Expected result:** Every line prints `OK` (including `POST /jmap/ Mailbox/get (other accountId=... blocked)`) and ends with `All authorization checks passed.`

---

## 3. Passive Web, TLS & Header Verification

These checks verify Nginx headers, TLS configuration, and exposed paths without sending destructive payloads.

### A. TLS / SSL Protocols & Ciphers (`sslscan`)

```bash
sslscan auth.company.test:443
```

**What to verify:**
* `SSLv2`, `SSLv3`, `TLSv1.0`, `TLSv1.1` are all **disabled**; only **TLSv1.2** and **TLSv1.3** are **enabled**.
* Heartbleed: **not vulnerable**; TLS Compression: **disabled**; Session renegotiation: **not supported**.
* Supported ciphers list contains **only** modern forward-secret AEAD ciphers (`TLS_AES_*`, `TLS_CHACHA20_*`, `ECDHE-*-GCM-*`, `ECDHE-*-CHACHA20-POLY1305`) — no `SHA1`, `CBC`, or `CAMELLIA` fallbacks.

### B. HTTP Security Headers & Server Banner (`curl` / `whatweb`)

```bash
# Quick header check with curl (drop -k on production with a real certificate)
curl -skI https://auth.company.test/
curl -skI https://mail.company.test/

# Or with whatweb (if installed)
whatweb -v https://auth.company.test
```

**What to verify:**
* `Server: nginx` (no version number shown — enforced by `server_tokens off;`).
* On **production** (`infra/nginx/templates/default.conf.template`):
  * `mail.<domain>` sends `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
  * `https://auth.<domain>/` redirects to `https://mail.<domain>/` (does not expose `/admin/`).
  * `https://auth.<domain>/admin` and `https://auth.<domain>/realms/master/` return `403 Forbidden` from any non-allowlisted IP.

### C. OWASP ZAP Passive Baseline Scan (Safe, Read-Only)

Runs a safe ~1-minute passive crawl via Docker without sending active attack payloads:

```bash
mkdir -p /tmp/zap-out && chmod 777 /tmp/zap-out

# Local lab: pass --add-host pointing to your Docker/WSL host IP (e.g. 172.19.247.121)
docker run --rm \
  --add-host=auth.company.test:172.19.247.121 \
  --add-host=mail.company.test:172.19.247.121 \
  -v /tmp/zap-out:/zap/wrk:rw \
  ghcr.io/zaproxy/zaproxy:stable zap-baseline.py \
  -t https://auth.company.test -r zap-auth.html -I
```

Repeat with `-t https://mail.company.test -r zap-mail.html -I` to check the mail host. Open `/tmp/zap-out/zap-auth.html` and `/tmp/zap-out/zap-mail.html` in a browser to review the report.

**Expected result:** `FAIL-NEW: 0` (only low/informational warnings such as optional `Permissions-Policy` or `COEP` headers).

### D. Optional Lab-Only Scanners (`nikto`, `nuclei`, `gobuster`)

When testing against your **local lab** from a separate VM (such as Kali):
* **Directory scan:** `gobuster dir -u https://auth.company.test -w /usr/share/wordlists/dirb/common.txt -k -x json,env,config` — should return no `.env`, `.config`, `.json`, or hidden files.
* **Web misconfig scan:** `nikto -h https://auth.company.test -ssl -Tuning 1,2,3` — should report 0 vulnerabilities.
* **CVE template scan:** `nuclei -u https://auth.company.test` — should report 0 Critical/High/Medium findings.

> **Local lab vs. production note:**
> * Your local dev config (`infra/nginx/conf/default.conf`) leaves Keycloak `/admin/` open for convenience and proxies `mail.company.test/` to Stalwart. Your **production** config (`infra/nginx/templates/default.conf.template`) locks `/admin` and `/realms/master` behind `admin-allow.conf`, redirects `auth.<domain>/` to `mail.<domain>/`, serves the React app on `mail.<domain>/`, and adds all security headers.
> * When scanning a WSL2 lab via a Windows host IP, scanners like `nuclei` may also see Windows host ports (`445` SMB, `5353` mDNS). Those come from Windows, not from the Docker mail stack.

---

## 4. Built-In Application & Business-Logic Protections

Keep these invariants intact whenever modifying `admin-api`, `frontend`, or `infra/nginx`:

| Area | Protection | Where it lives |
|---|---|---|
| **MTA hook isolation** | `/admin-api/mta-hook` returns `404` externally; only reachable inside Docker | `infra/nginx/conf/default.conf`, `infra/nginx/templates/default.conf.template` |
| **Quarantine release** | `X-Office-Release` bypass tokens are single-use with a 5-minute TTL | `admin-api/src/quarantine.ts` |
| **Forgot password** | Constant `{ status: 'accepted' }` response prevents account enumeration | `admin-api/src/routes/password.ts` |
| **Staff role hierarchy** | `loadTarget` blocks self-edits (by ID and email) and enforces `canManage` / `canGive` | `admin-api/src/routes/staff.ts` |
| **Staff deactivation** | `POST /staff/:id/leaver` disables sign-in, revokes sessions & app passwords, removes all shared mailbox group memberships, and requires a confirmation checkbox in the UI | `admin-api/src/routes/staff.ts`, `frontend/src/pages/AdminStaffPage.tsx` |
| **Reserved `left-` prefix** | Blocked on new staff usernames, shared mailboxes, team lists, and list members | `admin-api/src/routes/staff.ts`, `admin-api/src/routes/shared.ts` |
| **Team list domain lock** | Team list recipients and allowed senders must belong to the company mail domain | `admin-api/src/routes/shared.ts` |
| **Backup safety** | Backup folder paths reject `..` traversal and root `/`; `composeProject` is locked server-side | `admin-api/src/routes/backups.ts` |
| **Error handling** | Upstream Keycloak/Stalwart errors are logged server-side and sanitized before returning to clients | `admin-api/src/server.ts`, `account.ts`, `staff.ts`, `shared.ts` |
| **TLS & headers** | TLS 1.2/1.3 only, modern `ECDHE`+`GCM`/`CHACHA20` ciphers, `server_tokens off`, HSTS/anti-clickjacking headers | `infra/nginx/templates/default.conf.template` |
