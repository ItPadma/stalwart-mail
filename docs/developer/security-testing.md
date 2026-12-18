# Security Checks & Verification Guide

This guide explains every automated and manual security check configured for **Office Email**, so any developer or IT admin on the team can verify the platform before releasing or after making changes.

> **Important:** Only run active or passive web scans against **your own local lab, staging, or production servers** that you own and are authorized to test.

---

## 1. Automated CI Security Checks (GitHub Actions & Dependabot)

```text
  Dependabot (.github/dependabot.yml)
        │  opens weekly PRs for outdated packages
        ▼
  Push / PR to master (or Monday 09:00 WIB / manual Run workflow)
        │
        ▼
  GitHub Actions (.github/workflows/security.yml)
        ├── 1. gitleaks     → scans full git history for leaked secrets
        ├── 2. npm audit    → checks High/Critical npm CVEs
        ├── 3. Trivy (fs)   → scans repo lockfiles & configs
        └── 4. Trivy (img)  → builds admin-api/Dockerfile & scans OS + Node runtime
        │
        ▼ (all 4 green → safe to deploy to VPS)
  Live Server Checks (authz-test.sh + sslscan + OWASP ZAP baseline)
        └── verifies live HTTPS, Nginx rules, 401/403 roles & JMAP IDOR
```

### A. GitHub Actions Workflow ([`.github/workflows/security.yml`](../../.github/workflows/security.yml))

Runs automatically on every **push to `master`**, every **PR to `master`**, every **Monday at 09:00 WIB** (`0 2 * * 1` UTC, to catch newly published CVEs even with no new commits), or manually via **Run workflow** (`workflow_dispatch`). The workflow uses least-privilege `permissions: contents: read` so it can never push changes.

| Job | Tool | How it works & why |
|---|---|---|
| **`secret-scan`** | `gitleaks` | Uses `fetch-depth: 0` to scan the **entire git history** (not just the latest commit) with GitHub's built-in `GITHUB_TOKEN`. Fails if any password, key, or token is found. |
| **`npm-audit`** | `npm audit` | Runs `npm audit --audit-level=high` in `admin-api/`, and `npm audit --omit=dev --audit-level=high` in `frontend/` (`--omit=dev` ignores build-only dev tools that never ship to browsers). |
| **`trivy-fs`** | `Trivy (fs)` | Runs `aquasec/trivy:latest fs /src` read-only (`:ro`) with `--severity HIGH,CRITICAL --ignore-unfixed --exit-code 1`. Skips `/src/keycloak-theme/package-lock.json` because the Keycloak theme is compiled offline once into a `.jar` and never runs Node on the server. |
| **`trivy-image`** | `Trivy (image)` | Builds `./admin-api` (`office-email-admin-api:ci`) and scans the **built container image** (Alpine Linux OS packages + Node runtime files) with `--severity HIGH,CRITICAL --ignore-unfixed --exit-code 1`. |

> **Why [`admin-api/Dockerfile`](../../admin-api/Dockerfile) strips `npm`, `corepack`, and `yarn`:**
> The `node:22-alpine` base image pre-installs `npm`, `corepack`, and `yarn`, which bundle `node-tar` packages frequently flagged by Trivy. Because the running container only executes `node dist/server.js`, those package managers are removed in the same `RUN` layer right after `npm ci --omit=dev`, shrinking the attack surface and keeping `trivy-image` at 0 High/Critical CVEs.

### B. Dependabot ([`.github/dependabot.yml`](../../.github/dependabot.yml))

Checks for outdated dependencies every week across 3 ecosystems:
* `/admin-api` (`npm`, max 5 open PRs) — `minor` and `patch` updates are grouped into a single PR (`groups: minor-and-patch`) to avoid PR spam, while breaking **major** updates stay in separate PRs.
* `/frontend` (`npm`, max 5 open PRs) — same `minor-and-patch` grouping.
* `/` (`github-actions`, max 3 open PRs) — keeps workflow actions (`actions/checkout`, `setup-node`, `gitleaks-action`) up to date.

**Weekly Dependabot workflow:**
1. Every Dependabot PR automatically triggers all 4 jobs in `security.yml`.
2. If a **minor/patch group PR** passes all 4 checks (green), review and merge.
3. Keep **major version PRs** (e.g., Capacitor 7 → 9, which requires Node 24) separate until you intentionally plan the upgrade.

### C. Running the CI checks locally before pushing

```bash
# 1. Dependency audit
cd admin-api && npm audit --audit-level=high
cd ../frontend && npm audit --omit=dev --audit-level=high

# 2. Build & type-check
cd ../admin-api && npx tsc --noEmit && npm run build
cd ../frontend && npm run lint && npm run build

# 3. Trivy repo scan (requires Docker)
cd ..
docker run --rm -v "$PWD:/src:ro" aquasec/trivy:latest fs /src \
  --severity HIGH,CRITICAL --ignore-unfixed \
  --skip-files /src/keycloak-theme/package-lock.json \
  --exit-code 1

# 4. Trivy Docker image scan (requires Docker)
docker build -t office-email-admin-api:ci ./admin-api
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:latest image \
  --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 office-email-admin-api:ci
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
