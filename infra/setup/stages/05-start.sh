# Stage 5 "start" (normal user; asks for sudo once for the folder check):
# data folders, database, Stalwart first start (wizard answered by script), Keycloak realm import, secret, users.
#   infra/setup/setup.sh start
need_not_root
load_env
KC_FILES="$INFRA/keycloak"; [ "${GOLIVE_TEST:-}" = 1 ] && KC_FILES="$TEST_HOME/keycloak"

step "Files from the laptop ($EXPORT_DIR)"
[ -s "$EXPORT_DIR/company-realm.json" ] && ok "realm file" || die "missing $EXPORT_DIR/company-realm.json (laptop: setup.sh export <domain>, then scp)"
ls "$EXPORT_DIR"/stalwart/*.json >/dev/null 2>&1 && ok "Stalwart settings ($(ls "$EXPORT_DIR"/stalwart/*.json | wc -l) files)" || die "missing $EXPORT_DIR/stalwart/"
[ -s "$EXPORT_DIR/office-mail-theme.jar" ] && ok "login theme" || die "missing $EXPORT_DIR/office-mail-theme.jar"
grep -q "\.$DOMAIN" "$EXPORT_DIR/company-realm.json" || die "the realm file was made for another domain: export again with $DOMAIN"
if [ "${GOLIVE_TEST:-}" != 1 ]; then
  mkdir -p "$KC_FILES/import"
  cp "$EXPORT_DIR/office-mail-theme.jar" "$KC_FILES/office-mail-theme.jar"
  cp "$EXPORT_DIR/company-realm.json" "$KC_FILES/import/company-realm.json"
  ok "copied to infra/keycloak/"
  step "Data folders and final checks (sudo)"
  sudo "$INFRA/scripts/prepare-server.sh" || die "fix the FIX lines above, then run this stage again"
fi

step "Database"
dc up -d postgres >/dev/null 2>&1
wait_for "PostgreSQL ready" 90 dc exec -T postgres pg_isready -U stalwart -d stalwart || die "database did not start: docker compose logs postgres"
DBS="$(dc exec -T postgres psql -U stalwart -d postgres -Atc 'select datname from pg_database')"
for db in stalwart keycloak mail_archive; do
  echo "$DBS" | grep -qx "$db" && ok "database $db" || fix "database $db missing (Manual › Stage 5 › database missing)"
done
[ "${FIXES:-0}" = 0 ] || finish

step "Stalwart (first start)"
RECOVERY=(--user admin --password "$STALWART_RECOVERY_PASSWORD")
dc_recovery up -d stalwart >/dev/null 2>&1
wait_for "Stalwart answering" 120 http_up "$STALWART_LOCAL_URL/" || die "Stalwart not answering: docker compose logs stalwart"
if stalwart_py "${RECOVERY[@]}" show Domain 2>/dev/null | grep -q "\"$DOMAIN\""; then
  ok "already set up (domain $DOMAIN exists)"
else
  stalwart_py "${RECOVERY[@]}" bootstrap --hostname "mx.$DOMAIN" --domain "$DOMAIN" --pg-password "$POSTGRES_PASSWORD" \
    || die "the automatic wizard failed (above). Manual way: Go-Live Guide Step 11"
  dc_recovery restart stalwart >/dev/null 2>&1
  sleep 5
  wait_for "Stalwart restarted in normal mode" 120 http_up "$STALWART_LOCAL_URL/"
  sleep 5
  stalwart_py "${RECOVERY[@]}" show Domain | grep -q "\"$DOMAIN\"" && ok "domain $DOMAIN created" || fix "domain $DOMAIN not found after setup"
fi
stalwart_py "${RECOVERY[@]}" allow-docker | sed 's/^/  /' || fix "could not protect Docker's addresses from blocking (Manual › Stage 5)"

step "Keycloak (realm import)"
dc up -d keycloak >/dev/null 2>&1
kc() { dc exec -T keycloak /opt/keycloak/bin/kcadm.sh "$@"; }
kclogin() { kc config credentials --server http://localhost:8080 --realm master --user admin --password "$KEYCLOAK_ADMIN_PASSWORD" >/dev/null 2>&1; }
wait_for "Keycloak started" 240 kclogin || die "Keycloak did not start: docker compose logs keycloak"
kc get realms/company --fields realm >/dev/null 2>&1 && ok "realm company present" || die "realm not imported: docker compose logs keycloak | grep -i import"
CID="$(kc get clients -r company -q clientId=mail-admin-api --fields id --format csv --noquotes 2>/dev/null | tr -d '\r' || true)"
[ -n "$CID" ] || die "client mail-admin-api missing in the realm"
if [ -z "${KC_ADMIN_CLIENT_SECRET:-}" ]; then
  kc create "clients/$CID/client-secret" -r company >/dev/null
  SECRET="$(kc get "clients/$CID/client-secret" -r company --fields value --format csv --noquotes | tr -d '\r' || true)"
  [ -n "$SECRET" ] && set_env KC_ADMIN_CLIENT_SECRET "$SECRET" && ok "new mail-admin-api secret → .env" || fix "could not read the new secret"
else
  ok "mail-admin-api secret already in .env"
fi
ROLES="$(kc get-roles -r company --uusername service-account-mail-admin-api --cclientid realm-management --effective 2>/dev/null | sed -n 's/.*"name" *: *"\([^"]*\)".*/\1/p' || true)"
for r in manage-users view-users query-users view-realm; do
  echo "$ROLES" | grep -qx "$r" && ok "service account role $r" || {
    kc add-roles -r company --uusername service-account-mail-admin-api --cclientid realm-management --rolename "$r" >/dev/null 2>&1 \
      && ok "service account role $r added" || fix "service account role $r missing"; }
done
LEFT="$(kc get clients -r company --fields clientId,redirectUris,webOrigins 2>/dev/null | grep -c 'company.test\|localhost:5173' || true)"
[ "$LEFT" = 0 ] && ok "no laptop addresses left in the clients" || fix "$LEFT laptop address(es) left in the clients: check them in the console"

make_user() {  # username email temporary(true/false) [role]
  local u="$1" e="$2" temp="$3" role="${4:-}" pw
  if [ -n "$(kc get users -r company -q username="$u" -q exact=true --fields id --format csv --noquotes 2>/dev/null | tr -d '\r')" ]; then
    ok "user $u already exists"; return
  fi
  kc create users -r company -s username="$u" -s email="$e" -s emailVerified=true -s enabled=true >/dev/null \
    || { fix "could not create user $u"; return; }
  pw="$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)"
  if [ "$temp" = true ]; then kc set-password -r company --username "$u" --new-password "$pw" --temporary >/dev/null
  else kc set-password -r company --username "$u" --new-password "$pw" >/dev/null; fi
  [ -n "$role" ] && kc add-roles -r company --uusername "$u" --rolename "$role" >/dev/null
  ok "user $u created${role:+ with $role}"
  printf '        %spassword for %s: %s%s  ← save in the password manager now (shown only once)\n' "$B" "$u" "$pw" "$N"
}
step "Users"
make_user admin "admin@$DOMAIN" false
SUPER="${SUPERADMIN_USER:-}"
[ -n "$SUPER" ] || SUPER="$(ask "Your own username (the part before @$DOMAIN), gets Super admin:")"
[ -n "$SUPER" ] && make_user "$SUPER" "$SUPER@$DOMAIN" true mail-super-admin || note "no personal user made (add one in the Keycloak console)"

finish "Next: infra/setup/setup.sh stalwart"
