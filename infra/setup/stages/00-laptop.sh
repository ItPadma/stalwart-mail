# Stage group "laptop": export, test, test-clean. Sourced by setup.sh (lib.sh already loaded).

laptop_export() {   # $1 = domain
  local domain="$1" lenv="$INFRA/.env"
  [ -n "$domain" ] || die "give the domain: setup.sh export <domain>"
  [ -f "$INFRA/docker-compose.yml" ] && [ -f "$lenv" ] || die "run this on the laptop project (infra/.env + docker-compose.yml)"
  grep -q '^COMPOSE_FILE=docker-compose.prod.yml' "$lenv" && die "this looks like the server (.env uses the prod file); export runs on the laptop"
  set -a; . "$lenv"; set +a
  mkdir -p "$EXPORT_DIR/stalwart"

  step "1/3 Keycloak realm (Keycloak stops for about a minute)"
  chmod 777 "$EXPORT_DIR"
  (cd "$INFRA" && docker compose stop keycloak >/dev/null)
  if (cd "$INFRA" && docker compose run --rm --no-deps -v "$EXPORT_DIR":/export keycloak \
        export --realm company --users realm_file --file /export/company-realm-laptop.json >/tmp/kc-export.log 2>&1); then
    ok "realm exported"
  else
    fix "realm export failed – last lines:"; tail -5 /tmp/kc-export.log
  fi
  (cd "$INFRA" && docker compose start keycloak >/dev/null)
  chmod 755 "$EXPORT_DIR"
  python3 "$INFRA/scripts/prepare-realm.py" "$EXPORT_DIR/company-realm-laptop.json" "$domain" "$EXPORT_DIR/company-realm.json" \
    && rm -f "$EXPORT_DIR/company-realm-laptop.json" || fix "prepare-realm.py failed"
  ( sleep 30; cd "$INFRA" && docker compose restart nginx >/dev/null 2>&1 ) &

  step "2/3 Stalwart settings"
  [ -n "${STALWART_API_KEY:-}" ] || die "STALWART_API_KEY missing in the laptop .env"
  python3 "$TOOLS/stalwart.py" --url http://127.0.0.1:8080 --token "$STALWART_API_KEY" --env "$lenv" export --out "$EXPORT_DIR/stalwart" \
    || fix "Stalwart export failed"

  step "3/3 Login theme"
  local jar; jar="$(ls "$REPO"/keycloak-theme/dist_keycloak/*all-other-versions*.jar 2>/dev/null | head -1)"
  [ -n "$jar" ] && cp "$jar" "$EXPORT_DIR/office-mail-theme.jar" && ok "theme jar" || fix "theme jar not found in keycloak-theme/dist_keycloak/"
  wait
}

case "$STAGE" in
  export)
    laptop_export "${1:-}"
    echo
    [ "${FIXES:-0}" = 0 ] || die "export incomplete (see FIX lines)"
    echo "  Done. Copy it to the server (Step 5 of the manual):"
    echo "    scp -r $EXPORT_DIR mailadmin@<server-ip>:office-email/infra/setup/"
    echo "  Delete it from the laptop after go-live: rm -rf $EXPORT_DIR"
    ;;

  test)   # re-run this file in test mode
    exec env GOLIVE_TEST=1 "$SETUP/setup.sh" test-run ;;

  test-run)
    [ "${GOLIVE_TEST:-}" = 1 ] || die "use: setup.sh test"
    step "Test copy in $TEST_HOME (project 'golivetest', Stalwart test port 18080, nothing else published)"
    docker compose ls -a 2>/dev/null | grep -q '^golivetest' && die "a test is already there: setup.sh test-clean first"
    v="$(docker compose version --short 2>/dev/null)"
    printf '%s\n2.24.4\n' "${v#v}" | sort -V -C 2>/dev/null && die "Docker Compose $v is too old for the test (needs 2.24.4+)" || ok "Docker Compose $v"
    mkdir -p "$TEST_HOME"/{data/stalwart/data,data/stalwart/etc,data/postgres,data/admin-api,data/archive,data/backups/staging,keycloak/import}
    laptop_export golive.test
    [ "${FIXES:-0}" = 0 ] || die "export failed: nothing started"
    sed -e 's/^DOMAIN=.*/DOMAIN=golive.test/' \
        -e "s#^STALWART_DIR=.*#STALWART_DIR=$TEST_HOME/data/stalwart#" -e "s#^POSTGRES_DIR=.*#POSTGRES_DIR=$TEST_HOME/data/postgres#" \
        -e "s#^ADMIN_API_DIR=.*#ADMIN_API_DIR=$TEST_HOME/data/admin-api#" -e "s#^ARCHIVE_DIR=.*#ARCHIVE_DIR=$TEST_HOME/data/archive#" \
        -e "s#^BACKUP_DIR=.*#BACKUP_DIR=$TEST_HOME/data/backups#" -e "s#^BACKUP_STAGING_DIR=.*#BACKUP_STAGING_DIR=$TEST_HOME/data/backups/staging#" \
        "$INFRA/.env.production.example" > "$ENV_FILE"
    echo "TEST_HOME=$TEST_HOME" >> "$ENV_FILE"
    for v in POSTGRES_PASSWORD KEYCLOAK_DB_PASSWORD ARCHIVE_DB_PASSWORD KEYCLOAK_ADMIN_PASSWORD STALWART_RECOVERY_PASSWORD MTA_HOOK_SECRET RESTIC_PASSWORD; do
      set_env "$v" "$(secret)"
    done
    cp "$EXPORT_DIR/office-mail-theme.jar" "$TEST_HOME/keycloak/"
    cp "$EXPORT_DIR/company-realm.json" "$TEST_HOME/keycloak/import/"
    ok "test settings ready"
    export SUPERADMIN_USER=superadmin.test
    ( STAGE=start;    . "$SETUP/stages/05-start.sh" ) || die "stage start failed in the test (output above)"
    ( STAGE=stalwart; . "$SETUP/stages/06-stalwart.sh" ) || die "stage stalwart failed in the test (output above)"
    echo
    echo "  ${G}Test finished.${N} Send me the whole output. Then remove it all: infra/setup/setup.sh test-clean"
    ;;

  test-clean)
    TEST_HOME="${TEST_HOME:-$HOME/golive-test}"
    step "Removing the test copy"
    docker compose -p golivetest down -v --remove-orphans 2>/dev/null && ok "test containers and volumes removed" || note "no test containers"
    if [ -d "$TEST_HOME" ]; then
      docker run --rm -v "$TEST_HOME":/t postgres:18@sha256:64c8b0d31e4ab6ea665e8426ea406a94bf52de3c05b3a4a8bf713704eefa9328 \
        sh -c 'rm -rf /t/* /t/.[!.]*' && rmdir "$TEST_HOME" && ok "$TEST_HOME removed"
    fi
    docker volume ls -q | grep -q '^golivetest_' && fix "test volumes left: docker volume ls | grep golivetest" || ok "no test volumes left"
    docker ps -a --format '{{.Names}}' | grep -q '^golivetest' && fix "test containers left" || ok "no test containers left"
    note "your normal setup was not touched: cd infra && docker compose ps"
    ;;
esac
