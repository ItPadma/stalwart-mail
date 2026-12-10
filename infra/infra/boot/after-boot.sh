#!/bin/sh
# Start order after a reboot (run by office-mail-boot.service).
# After a reboot Docker starts every container at the same time and ignores depends_on. Stalwart then
# starts before Postgres / Keycloak are ready and can stay half-broken (500 on /jmap/session after login).
# Order here: Postgres -> Keycloak (until it really answers) -> Stalwart -> admin-api + nginx.
# Works on the laptop and on the server (infra/.env picks the compose file).
set -u
cd "$(dirname "$0")/.." || exit 1
log() { echo "after-boot: $*"; }

# 1. Postgres
i=0
until docker compose exec -T postgres pg_isready -q >/dev/null 2>&1; do
  i=$((i + 1))
  [ "$i" -ge 60 ] && { log "Postgres not ready after 5 minutes, giving up"; exit 1; }
  sleep 5
done
log "Postgres ready"

# 2. Keycloak: restart, then wait until the realm answers (it can take 1-2 minutes)
docker compose restart keycloak
i=0
until docker compose exec -T nginx wget -q -O /dev/null http://keycloak:8080/realms/company/.well-known/openid-configuration 2>/dev/null; do
  i=$((i + 1))
  [ "$i" -ge 60 ] && { log "Keycloak not answering after 5 minutes, going on"; break; }
  sleep 5
done
log "Keycloak ready"

# 3. Stalwart (checks logins with Keycloak, so it comes after it)
docker compose restart stalwart
i=0
while :; do
  h="$(docker compose ps --format '{{.Health}}' stalwart 2>/dev/null)"
  [ "$h" = healthy ] && break
  [ -z "$h" ] && { sleep 30; break; }          # no health check: just give it time
  i=$((i + 1))
  [ "$i" -ge 36 ] && { log "Stalwart not healthy after 3 minutes, going on"; break; }
  sleep 5
done
log "Stalwart ready"

# 4. admin-api + nginx
docker compose restart admin-api nginx
log "done"
