# Stage 6 "stalwart" (normal user; asks for sudo once to read the Cloudflare token):
# copies the tested laptop settings, certificate for mx. + DKIM through Cloudflare, admin-api key, emergency key off.
#   infra/setup/setup.sh stalwart [--dry-run]      --dry-run: only show what would change
need_not_root
load_env
RECOVERY=(--user admin --password "$STALWART_RECOVERY_PASSWORD")

step "Temporary admin login on"
dc_recovery up -d stalwart >/dev/null 2>&1
wait_for "Stalwart answering" 120 http_up "$STALWART_LOCAL_URL/" || die "Stalwart not answering: docker compose logs stalwart"
sleep 3

stalwart_py "${RECOVERY[@]}" allow-docker > /tmp/stalwart-allow.log 2>&1 || FIXES=$((${FIXES:-0}+1))
sed 's/^/  /' /tmp/stalwart-allow.log

step "Settings from the laptop (only what differs is changed)"
if ! stalwart_py "${RECOVERY[@]}" apply --domain "$DOMAIN" ${1:+"$1"} > /tmp/stalwart-apply.log 2>&1; then FIXES=$((${FIXES:-0}+1)); fi
sed 's/^/  /' /tmp/stalwart-apply.log
[ "${1:-}" = "--dry-run" ] && { note "dry run: nothing changed"; exit 0; }

step "Calendar (RSVP page on mail.$DOMAIN, invitations into the calendar, Stalwart reminder emails off)"
if ! stalwart_py "${RECOVERY[@]}" calendar --domain "$DOMAIN" > /tmp/stalwart-calendar.log 2>&1; then FIXES=$((${FIXES:-0}+1)); fi
sed 's/^/  /' /tmp/stalwart-calendar.log

step "Checks"
BAD="$(stalwart_py "${RECOVERY[@]}" show SpamFileExtension | python3 -c 'import sys,json; print(" ".join(sorted(str(x.get("extension")) for x in json.load(sys.stdin) if x.get("isBad"))))' || true)"
for e in xlsm docm pptm wsf img vhd one; do
  [[ " $BAD " == *" $e "* ]] || fix "blocked type .$e missing from the Bad list"
done
[ "${FIXES:-0}" = 0 ] && ok "Bad list: $(wc -w <<< "$BAD") blocked types"
SIEVE_FILE="$INFRA/stalwart/sieve/block-attachments.sieve"
if stalwart_py "${RECOVERY[@]}" show SieveSystemScript | SF="$SIEVE_FILE" python3 -c '
import sys, json, os
want = open(os.environ["SF"]).read().strip()
have = [str(x.get("contents", "")).strip() for x in json.load(sys.stdin) if x.get("name") == "block-attachments"]
sys.exit(0 if have and have[0] == want else 1)'; then
  ok "Sieve block-attachments identical to the file in git"
else
  note "Sieve block-attachments differs from $SIEVE_FILE (the laptop copy was applied; compare in Stalwart › Sieve)"
fi

step "admin-api key"
if [ -z "${STALWART_API_KEY:-}" ]; then
  KEY="$(stalwart_py "${RECOVERY[@]}" apikey)" && [ -n "$KEY" ] && set_env STALWART_API_KEY "$KEY" && ok "new API key → .env" \
    || fix "API key not made (manual: Go-Live Guide Step 11 item 8)"
else
  stalwart_py --token "$STALWART_API_KEY" show Jmap >/dev/null 2>&1 && ok "API key in .env works" || fix "API key in .env is refused: empty STALWART_API_KEY in .env and run again"
fi

if [ "${GOLIVE_TEST:-}" = 1 ]; then
  note "test: certificate and DNS part skipped (needs the real domain on Cloudflare)"
else
  step "Certificate for mx.$DOMAIN and DKIM (Stalwart → Cloudflare)"
  CF_TOKEN="$(sudo awk -F'= *' '/dns_cloudflare_api_token/{print $2}' /root/.secrets/cloudflare.ini 2>/dev/null)"
  [ -n "$CF_TOKEN" ] || die "no Cloudflare token: run stage 'certs' first"
  if ! stalwart_py "${RECOVERY[@]}" tls --domain "$DOMAIN" --cf-token "$CF_TOKEN" --email "${ACME_EMAIL:-postmaster@$DOMAIN}" \
       > /tmp/stalwart-tls.log 2>&1; then FIXES=$((${FIXES:-0}+1)); fi
  sed 's/^/  /' /tmp/stalwart-tls.log
  unset CF_TOKEN
  got_cert() { echo | timeout 8 openssl s_client -connect 127.0.0.1:993 -servername "mx.$DOMAIN" 2>/dev/null \
               | openssl x509 -noout -issuer 2>/dev/null | grep -qi "let's encrypt"; }
  wait_for "Let's Encrypt certificate on mx.$DOMAIN (ports 465/993)" 300 got_cert \
    || note "not yet: Stalwart › Logs, search 'acme' (Manual › Stage 6 › certificate)"
fi

step "Temporary admin login off"
dc up -d stalwart >/dev/null 2>&1
wait_for "Stalwart restarted without the temporary login" 120 http_up "$STALWART_LOCAL_URL/"

finish "Next: infra/setup/setup.sh apps"
