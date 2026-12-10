#!/bin/sh
# Start order after a reboot (run by office-mail-boot.service).
# After a reboot Docker starts every container at the same time and ignores depends_on, so Stalwart and
# Keycloak can start before Postgres is ready and stay half-broken (500 errors after login).
# This waits for Postgres, then restarts Stalwart + Keycloak, then admin-api + nginx.
# Works on the laptop and on the server (infra/.env picks the compose file).
set -u
cd "$(dirname "$0")/.." || exit 1
log() { echo "after-boot: $*"; }

i=0
until docker compose exec -T postgres pg_isready -q >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -ge 60 ] && { log "Postgres not ready after 5 minutes, giving up"; exit 1; }
  sleep 5
done
log "Postgres ready"

docker compose restart stalwart keycloak
i=0
while :; do
  h="$(docker compose ps --format '{{.Health}}' stalwart 2>/dev/null)"
  [ "$h" = healthy ] && break
  [ -z "$h" ] && { sleep 30; break; }          # no health check: just give it time
  i=$((i + 1))
  [ "$i" -ge 36 ] && { log "Stalwart not healthy after 3 minutes, going on"; break; }
  sleep 5
done
sleep 20                                         # Keycloak has no health check: give it time to start
docker compose restart admin-api nginx
log "done"
