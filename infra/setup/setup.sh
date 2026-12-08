#!/usr/bin/env bash
# Office mail – setup in stages. Run from anywhere:  infra/setup/setup.sh <stage>
# Manual: "Setup Script Manual" doc. Manual way for every step: "Go-Live Guide" doc.
set -euo pipefail
STAGE="${1:-help}"; shift || true
. "$(dirname "$0")/lib.sh"

usage() {
cat <<TXT
${B}Laptop${N}
  export <domain>   Keycloak realm + Stalwart settings + login theme → infra/setup/export/ (copy to the server)
  test              rehearse the 'start' and 'stalwart' stages in a separate test copy (own ports and folder)
  test-clean        remove everything the test made

${B}Server, in this order${N}             (sudo = needs sudo)
  1 base [--disk /dev/vdb]   sudo   packages, Docker, timezone, updates; data disk at /data
  2 config                          .env with new secrets, web app domain + build
  3 certs                    sudo   Let's Encrypt for mail./auth./mx. (Cloudflare token)
  4 dns                      sudo   Cloudflare records: mail, auth (orange), mx (grey), MX, SPF, DMARC
  5 start                           data folders check, database, Stalwart first start, Keycloak + users
  6 stalwart                        all Stalwart settings, certificate for mx., DKIM, API key
  7 apps                            admin-api + Nginx, web checks
  8 backup                   sudo   backup timers + first backup
  9 check                           full check (DNS, PTR, port 25, certificates, containers, backups)
  status                            which stages are done
TXT
}

case "$STAGE" in
  help|-h|--help) usage ;;
  status)
    for s in base config certs dns start stalwart apps backup check; do
      is_done "$s" && echo "  ${G}✓${N} $s" || echo "  · $s"
    done ;;
  export|test|test-run|test-clean) . "$SETUP/stages/00-laptop.sh" "$@" ;;
  base)     . "$SETUP/stages/01-base.sh" "$@" ;;
  config)   . "$SETUP/stages/02-config.sh" "$@" ;;
  certs)    . "$SETUP/stages/03-certs.sh" "$@" ;;
  dns)      . "$SETUP/stages/04-dns.sh" "$@" ;;
  start)    . "$SETUP/stages/05-start.sh" "$@" ;;
  stalwart) . "$SETUP/stages/06-stalwart.sh" "$@" ;;
  apps)     . "$SETUP/stages/07-apps.sh" "$@" ;;
  backup)   . "$SETUP/stages/08-backup.sh" "$@" ;;
  check)    . "$SETUP/stages/09-check.sh" "$@" ;;
  *) usage; die "unknown stage '$STAGE'" ;;
esac
