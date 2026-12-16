# Android APK (Capacitor) Guide

How to build, sync, test, and customize the Android APK wrapping the React web app (`frontend/`).

---

## How It Works

- **One React codebase:** `frontend/src/` powers both the web app and the Android APK.
- **Zero web impact:** Native logic runs only when `Capacitor.isNativePlatform()` is true:
  - `frontend/src/config.ts`: `API_BASE` targets `https://mail.<OWN_DOMAIN>` inside the APK (`''` on web).
  - `frontend/src/auth/oidc.ts`: uses `localStorage` inside the APK so users stay signed in across app restarts (`sessionStorage` on web).
  - `frontend/src/App.tsx`: sets the Android status bar below the system bar (`overlaysWebView: false`).
  - `MainActivity.java`: handles Keycloak login/logout redirects back to `https://localhost/...`, clears stale OAuth history, and implements double-back-to-exit on Inbox and the Keycloak login screen.

---

## Updating & Building the APK (WSL + Windows Android Studio)

1. **After editing React code in WSL**, rebuild and sync into `frontend/android/`:
   ```bash
   cd ~/projects/office-email/frontend
   npm run android:sync
   ```
2. **Copy into a native Windows folder** (Android Studio works fastest outside `\\wsl$`):
   - First time:
     ```bash
     mkdir -p /mnt/d/office-mail-build/node_modules
     cp -r ~/projects/office-email/frontend/android /mnt/d/office-mail-build/
     cp -r ~/projects/office-email/frontend/node_modules/@capacitor /mnt/d/office-mail-build/node_modules/
     ```
   - Subsequent updates (assets + `MainActivity.java`):
     ```bash
     cp ~/projects/office-email/frontend/android/app/src/main/java/com/company/officemail/MainActivity.java \
       /mnt/d/office-mail-build/android/app/src/main/java/com/company/officemail/
     rm -rf /mnt/d/office-mail-build/android/app/src/main/assets/public
     cp -r ~/projects/office-email/frontend/android/app/src/main/assets/* \
       /mnt/d/office-mail-build/android/app/src/main/assets/
     ```
3. **In Windows Android Studio:**
   - Open `D:\office-mail-build\android` (use **JVM 21** if prompted for Gradle JVM).
   - Click **Build › Build Bundle(s) / APK(s) › Build APK(s)**.
   - Grab `D:\office-mail-build\android\app\build\outputs\apk\debug\app-debug.apk`.

---

## Server Requirements (Keycloak & Nginx)

For the APK (`https://localhost`) to sign in and call JMAP / `admin-api`:
1. **Keycloak (`company` realm › Clients › `mail-web` › Settings):**
   - **Valid redirect URIs:** add `https://localhost/`
   - **Valid post logout redirect URIs:** add `https://localhost/`
   - **Web origins:** add `https://localhost`
2. **Nginx CORS:** Allow `Access-Control-Allow-Origin: https://localhost` (and `OPTIONS` preflight) on `/admin-api/` and `/` (JMAP), as configured in `infra/nginx/conf/default.conf`.

---

## Before Production Rollout

- **Domain:** Update `OWN_DOMAIN` in `frontend/src/config.ts` and `allowNavigation` (`auth.<domain>`, `mail.<domain>`) in `frontend/capacitor.config.ts`.
- **App Name & Package ID:** Update `appName` and `appId` in `frontend/capacitor.config.ts` (and `strings.xml` / `build.gradle`) before distributing to staff.
- **App Icon & Splash Screen:** Replace icons via Android Studio's **Image Asset Studio** or `@capacitor/assets`.
- **Signed Release APK:** Use **Build › Generate Signed App Bundle / APK** with a release keystore (keep `*.jks` / `*.keystore` out of git — already git-ignored). Release builds automatically trust only system CAs (`network_security_config.xml`).

---

## Local Laptop Emulator Notes (LDPlayer / `company.test`)

Only needed when testing against laptop `company.test` (not needed once your VPS is live with Let's Encrypt):
1. Install `infra/nginx/certs/ca.crt` (public cert only) on the emulator (**Settings › Security › Install a certificate › CA certificate › VPN and apps**).
2. Forward Windows Wi-Fi IP `:443` → WSL2 IP `:443` via `netsh interface portproxy` + Windows Firewall rule, and add `<wifi-ip> mail.company.test auth.company.test` to `/system/etc/hosts` in LDPlayer.
