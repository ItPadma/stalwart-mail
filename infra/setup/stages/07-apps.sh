# Stage 7 "apps" (normal user): starts everything (admin-api, ClamAV, Nginx) and checks the web addresses locally.
#   infra/setup/setup.sh apps
need_not_root
load_env
for v in KC_ADMIN_CLIENT_SECRET STALWART_API_KEY MTA_HOOK_SECRET; do
  [ -n "${!v:-}" ] || die "$v is empty in .env (stages 'start' and 'stalwart' fill it)"
done
[ -n "${TELEGRAM_BOT_TOKEN:-}" ] || note "TELEGRAM_BOT_TOKEN empty: no alerts until you add it (then: docker compose up -d admin-api)"

step "Start everything"
dc up -d --build >/tmp/compose-up.log 2>&1 || { tail -20 /tmp/compose-up.log; die "docker compose up failed"; }
wait_for "admin-api running" 120 bash -c "cd '$INFRA' && docker compose logs --tail 30 admin-api 2>&1 | grep -q 'listening'"
sleep 3
dc ps --format '{{.Service}} {{.State}}' | while read -r s st; do
  [ "$st" = running ] && ok "$s running" || fix "$s is $st (docker compose logs $s)"
done
wait_for "ClamAV ready (first start downloads the virus list, a few minutes)" 600 \
  bash -c "cd '$INFRA' && docker compose ps clamav --format '{{.Health}}' | grep -q healthy" || note "ClamAV still starting; check later: docker compose ps clamav"

step "Web addresses (tested on this server, past Cloudflare)"
probe() {  # url expected-codes
  local code; code="$(curl -s -o /dev/null -m 10 -w '%{http_code}' --resolve "$(echo "$1" | cut -d/ -f3):443:127.0.0.1" "$1")"
  [[ " $2 " == *" $code "* ]] && ok "$1 → $code" || fix "$1 → $code (expected $2)"
}
probe "https://mail.$DOMAIN/" "200"
probe "https://mail.$DOMAIN/.well-known/jmap" "200 401"
probe "https://auth.$DOMAIN/realms/company" "200"
probe "https://mx.$DOMAIN/admin" "200 301 302"
probe "https://mail.$DOMAIN/admin-api/health" "200 401 404"
note "now open https://mail.$DOMAIN and sign in with your own user (temporary password from stage 'start')"

finish "Next: sudo infra/setup/setup.sh backup"
