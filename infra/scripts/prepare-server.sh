#!/usr/bin/env bash
# Office mail – prepare the live server before the first start, and check it is ready.
# Run from infra/:   sudo ./scripts/prepare-server.sh
# Safe to run again any time (it only creates what is missing and re-checks).
#   --cf-only   only refresh the Cloudflare IP list (used by the monthly job)
set -euo pipefail
cd "$(dirname "$0")/.."
INFRA="$PWD"
ok()   { printf '  \033[32mOK\033[0m    %s\n' "$*"; }
bad()  { printf '  \033[31mFIX\033[0m   %s\n' "$*"; PROBLEMS=$((PROBLEMS+1)); }
warn() { printf '  \033[33mNOTE\033[0m  %s\n' "$*"; }
PROBLEMS=0

[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
OWNER="${SUDO_USER:-root}"

refresh_cf() {
  local out="$INFRA/nginx/prod/cloudflare-realip.conf" tmp
  tmp="$(mktemp)"
  { echo "# Cloudflare addresses – made by scripts/prepare-server.sh on $(date -I). Do not edit by hand."
    for v in 4 6; do
      curl -fsS --max-time 20 "https://www.cloudflare.com/ips-v$v" | sed '/^\s*$/d; s/^/set_real_ip_from /; s/$/;/'
    done; } > "$tmp"
  if [ "$(grep -c set_real_ip_from "$tmp")" -ge 10 ]; then
    mv "$tmp" "$out"; chmod 644 "$out"; ok "Cloudflare IP list refreshed ($(grep -c set_real_ip_from "$out") ranges)"
  else
    rm -f "$tmp"; bad "could not download the Cloudflare IP list (kept the old one)"
  fi
}

if [ "${1:-}" = "--cf-only" ]; then
  refresh_cf
  docker compose exec -T nginx nginx -s reload >/dev/null 2>&1 || true
  exit 0
fi

echo "1. Settings file (.env)"
if [ ! -f .env ]; then
  bad "infra/.env missing: cp .env.production.example .env, then fill it in"; exit 1
fi
chmod 600 .env; chown "$OWNER": .env
set -a; . ./.env; set +a
for v in COMPOSE_FILE DOMAIN STALWART_DIR POSTGRES_DIR ADMIN_API_DIR ARCHIVE_DIR BACKUP_DIR BACKUP_STAGING_DIR \
         POSTGRES_PASSWORD KEYCLOAK_DB_PASSWORD ARCHIVE_DB_PASSWORD KEYCLOAK_ADMIN_PASSWORD MTA_HOOK_SECRET RESTIC_PASSWORD; do
  [ -n "${!v:-}" ] && ok "$v set" || bad "$v is empty"
done
for v in KC_ADMIN_CLIENT_SECRET STALWART_API_KEY TELEGRAM_BOT_TOKEN; do
  [ -n "${!v:-}" ] || warn "$v still empty (filled in later in the Go-Live Guide)"
done
for v in ALLOW_INTERNAL_RECOVERY ARCHIVE_AFTER_DAYS; do
  grep -q "^$v=" .env && bad "$v is a laptop-only setting: remove it from .env" || true
done
[ "${COMPOSE_FILE:-}" = "docker-compose.prod.yml" ] || bad "COMPOSE_FILE must be docker-compose.prod.yml"

echo "2. Data folders"
mk() {  # folder owner mode
  mkdir -p "$1"; chown "$2" "$1"; chmod "$3" "$1"; ok "$1 ($(df -h --output=target,avail "$1" | tail -1 | awk '{print "disk "$1", "$2" free"}'))"
}
mk "$STALWART_DIR"        root:root 755
mk "$STALWART_DIR/data"   root:root 750
mk "$STALWART_DIR/etc"    root:root 750
mk "$POSTGRES_DIR"        root:root 700
mk "$ADMIN_API_DIR"       1000:1000 750
mk "$ARCHIVE_DIR"         1000:1000 750
mk "$BACKUP_DIR"          "$OWNER":  750
mk "$BACKUP_STAGING_DIR"  "$OWNER":  750
mkdir -p backup keycloak/import; chown "$OWNER": backup; chmod 775 backup
[ "$(id -u "$OWNER")" = 1000 ] || warn "server user $OWNER is uid $(id -u "$OWNER"), not 1000: backups of the archive folder may be refused (Go-Live Guide, step 1)"
for d in "$STALWART_DIR" "$POSTGRES_DIR" "$BACKUP_DIR"; do
  [ "$(df --output=target "$d" | tail -1)" = "/" ] && warn "$d is on the system disk, not a data disk (fine only if that is what you want)"
done

echo "3. Cloudflare real-IP list"
refresh_cf
if [ ! -f /etc/cron.monthly/office-mail-cloudflare-ips ]; then
  printf '#!/bin/sh\ncd %s && ./scripts/prepare-server.sh --cf-only >/var/log/office-mail-cf-ips.log 2>&1\n' "$INFRA" > /etc/cron.monthly/office-mail-cloudflare-ips
  chmod 755 /etc/cron.monthly/office-mail-cloudflare-ips; ok "monthly refresh job installed"
fi

echo "4. Files copied from the laptop / built here"
[ -s keycloak/office-mail-theme.jar ] && ok "login theme jar" || bad "keycloak/office-mail-theme.jar missing (copy it from the laptop)"
[ -s ../frontend/dist/index.html ] && ok "web app built" || bad "frontend/dist missing: ./scripts/build-web.sh"
grep -q "OWN_DOMAIN = '$DOMAIN'" ../frontend/src/config.ts && ok "config.ts uses $DOMAIN" || bad "frontend/src/config.ts: OWN_DOMAIN / OIDC authority still not $DOMAIN"
[ -s clamav/clamd.conf ] && ok "clamd.conf" || bad "infra/clamav/clamd.conf missing"
ls keycloak/import/*.json >/dev/null 2>&1 && ok "realm file present (imported only if the realm does not exist yet)" || warn "no realm file in keycloak/import (fine after the first import)"

echo "5. Certificate"
CERT="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
if [ -f "$CERT" ]; then
  END=$(openssl x509 -enddate -noout -in "$CERT" | cut -d= -f2)
  NAMES=$(openssl x509 -noout -ext subjectAltName -in "$CERT" | tail -1)
  ok "certificate until $END"
  for h in mail auth mx; do echo "$NAMES" | grep -q "DNS:$h.$DOMAIN" && ok "covers $h.$DOMAIN" || bad "certificate does not cover $h.$DOMAIN"; done
else
  bad "no certificate yet: run the certbot step in the Go-Live Guide"
fi

echo "6. Admin allow list"
grep -qE '^allow [0-9]' nginx/prod/admin-allow.conf && \
  [ "$(grep -cE '^allow ' nginx/prod/admin-allow.conf)" -gt 3 ] && ok "office IP added" || warn "nginx/prod/admin-allow.conf has no office IP yet (Stalwart/Keycloak admin panels unreachable from outside)"

echo
if [ "$PROBLEMS" = 0 ]; then echo "Ready. Next: docker compose up -d (Go-Live Guide)"; else echo "$PROBLEMS thing(s) to fix above."; exit 1; fi
