# Stage 2 "config" (normal user): .env with new secrets, office IP for the admin pages, web app domain + build.
#   infra/setup/setup.sh config [<domain>]
need_not_root
docker info >/dev/null 2>&1 || die "Docker not usable by $(whoami): log out and in after stage 'base'"

step ".env"
if [ ! -f "$ENV_FILE" ]; then
  cp "$INFRA/.env.production.example" "$ENV_FILE"; chmod 600 "$ENV_FILE"; ok "made from .env.production.example"
else
  ok "exists – only empty values are filled in"
fi
. "$ENV_FILE"
DOMAIN_ARG="${1:-${DOMAIN:-}}"
[ -n "$DOMAIN_ARG" ] || DOMAIN_ARG="$(ask 'Domain (the part after @, e.g. majujaya.co.id):')"
[[ "$DOMAIN_ARG" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || die "'$DOMAIN_ARG' does not look like a domain"
set_env COMPOSE_FILE docker-compose.prod.yml
set_env DOMAIN "$DOMAIN_ARG"
made=0
for v in POSTGRES_PASSWORD KEYCLOAK_DB_PASSWORD ARCHIVE_DB_PASSWORD KEYCLOAK_ADMIN_PASSWORD STALWART_RECOVERY_PASSWORD MTA_HOOK_SECRET OFFICEBOX_TOKEN; do
  [ -n "$(grep "^$v=" "$ENV_FILE" | cut -d= -f2-)" ] || { set_env "$v" "$(secret)"; made=$((made+1)); }
done
[ -n "$(grep '^RESTIC_PASSWORD=' "$ENV_FILE" | cut -d= -f2-)" ] || { set_env RESTIC_PASSWORD "$(openssl rand -base64 32 | tr -d '\n')"; made=$((made+1)); }
ok "$made new secret(s) made; existing ones kept"
if [ -z "$(grep '^TELEGRAM_BOT_TOKEN=' "$ENV_FILE" | cut -d= -f2-)" ]; then
  read -r -s -p "  ? Telegram bot token of the NEW bot (Enter = later): " tg; echo
  [ -n "$tg" ] && set_env TELEGRAM_BOT_TOKEN "$tg" && ok "Telegram token saved" || note "Telegram token empty: add it later in .env, then: docker compose up -d admin-api"
fi
for v in ALLOW_INTERNAL_RECOVERY ARCHIVE_AFTER_DAYS NODE_EXTRA_CA_CERTS; do
  grep -q "^$v=" "$ENV_FILE" && fix "$v is laptop-only: remove the line from .env"
done
chmod 600 "$ENV_FILE"

step "Who may open the admin pages (Stalwart admin, Keycloak console)"
ALLOW="$INFRA/nginx/prod/admin-allow.conf"
if grep -qE '^allow [0-9]' "$ALLOW" && [ "$(grep -cE '^allow ' "$ALLOW")" -gt 3 ]; then
  ok "office IP already in: $(grep -E '^allow ' "$ALLOW" | sed -n '4,$p' | tr '\n' ' ')"
else
  ip="$(ask 'Office public IP (Enter = later):')"
  if [[ "$ip" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+(/[0-9]+)?$ ]]; then
    sed -i "s|^deny all;|allow $ip;      # office\ndeny all;|" "$ALLOW" && ok "allow $ip added"
  else
    note "no office IP yet: the admin pages stay closed from outside (edit $ALLOW later)"
  fi
fi

step "Web app"
CFG="$REPO/frontend/src/config.ts"
if grep -q "company\.test" "$CFG"; then
  sed -i "s/company\.test/$DOMAIN_ARG/g" "$CFG" && ok "config.ts now uses $DOMAIN_ARG (keep this local change; see manual)"
else
  grep -q "$DOMAIN_ARG" "$CFG" && ok "config.ts already uses $DOMAIN_ARG" || fix "config.ts has neither company.test nor $DOMAIN_ARG"
fi
"$INFRA/scripts/build-web.sh" >/tmp/build-web.log 2>&1 && ok "built ($(ls "$REPO/frontend/dist" | wc -l) files)" \
  || { fix "web build failed – last lines:"; tail -15 /tmp/build-web.log; }

echo
note "Save $ENV_FILE in the password manager NOW (restores need the same values): cat $ENV_FILE"
finish "Next: sudo infra/setup/setup.sh certs"
