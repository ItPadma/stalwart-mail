# Office mail setup – shared helpers. Sourced by setup.sh and every stage; not run by itself.

SETUP="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
INFRA="$(cd "$SETUP/.." && pwd)"
REPO="$(cd "$INFRA/.." && pwd)"
TOOLS="$SETUP/tools"
EXPORT_DIR="${EXPORT_DIR:-$SETUP/export}"
STATE="$SETUP/.state"

if [ -t 1 ]; then G=$'\033[32m'; R=$'\033[31m'; Y=$'\033[33m'; B=$'\033[1m'; N=$'\033[0m'; else G= R= Y= B= N=; fi
ok()    { printf '  %sOK%s    %s\n' "$G" "$N" "$*"; }
fix()   { printf '  %sFIX%s   %s\n' "$R" "$N" "$*"; FIXES=$((${FIXES:-0}+1)); }
note()  { printf '  %sNOTE%s  %s\n' "$Y" "$N" "$*"; }
step()  { printf '\n%s▸ %s%s\n' "$B" "$*" "$N"; }
die()   { printf '\n  %sSTOP%s  %s\n' "$R" "$N" "$*"; exit 1; }
ask()   { local a; read -r -p "  ? $1 " a; printf '%s' "$a"; }
confirm() { local a; read -r -p "  ? $1 [y/N] " a; [[ "$a" =~ ^[Yy]$ ]]; }

# ---- test mode (laptop): a separate project, own folder and ports; never touches the real one
if [ "${GOLIVE_TEST:-}" = 1 ]; then
  TEST_HOME="${TEST_HOME:-$HOME/golive-test}"
  ENV_FILE="$TEST_HOME/.env"
  EXPORT_DIR="$TEST_HOME/export"
  STATE="$TEST_HOME/.state"
  export STALWART_LOCAL_URL="http://127.0.0.1:18080"
  COMPOSE_ARGS=(-p golivetest --env-file "$ENV_FILE" -f "$INFRA/docker-compose.prod.yml" -f "$SETUP/test/compose.test.yml")
else
  ENV_FILE="$INFRA/.env"
  export STALWART_LOCAL_URL="${STALWART_LOCAL_URL:-http://127.0.0.1:8080}"
  COMPOSE_ARGS=(-f "$INFRA/docker-compose.prod.yml")
fi

# docker compose for this setup. "dc_recovery" adds the temporary Stalwart recovery admin.
dc()          { (cd "$INFRA" && docker compose "${COMPOSE_ARGS[@]}" "$@"); }
dc_recovery() { (cd "$INFRA" && docker compose "${COMPOSE_ARGS[@]}" -f "$SETUP/recovery.yml" "$@"); }

load_env() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE missing: run the 'config' stage first"
  set -a; . "$ENV_FILE"; set +a
  [ -n "${DOMAIN:-}" ] || die "DOMAIN is empty in $ENV_FILE"
}

# set_env NAME VALUE – replace or add one line in .env (value written as is)
set_env() {
  local name="$1" value="$2" tmp
  tmp="$(mktemp)"
  if grep -q "^$name=" "$ENV_FILE"; then
    awk -v n="$name" -v v="$value" 'BEGIN{FS=OFS="="} $1==n{print n "=" v; next} {print}' "$ENV_FILE" > "$tmp"
  else
    cat "$ENV_FILE" > "$tmp"; printf '%s=%s\n' "$name" "$value" >> "$tmp"
  fi
  cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
  export "$name=$value"
}

secret() { openssl rand -hex 24; }

need_root()     { [ "$(id -u)" = 0 ] || die "run this stage with sudo: sudo $0 $STAGE"; }
need_not_root() { [ "$(id -u)" != 0 ] || die "run this stage as your normal user (no sudo): $0 $STAGE"; }

# wait_for "what" seconds command...
wait_for() {
  local what="$1" secs="$2"; shift 2
  local i
  for ((i = 0; i < secs; i += 3)); do "$@" >/dev/null 2>&1 && { ok "$what"; return 0; }; sleep 3; done
  fix "$what: not ready after ${secs}s"; return 1
}

# any HTTP answer at all (even 404) means the service is up
http_up() { [ "$(curl -s -o /dev/null -m 5 -w '%{http_code}' "$1")" != 000 ]; }

public_ip() { curl -4 -fsS --max-time 10 https://api.ipify.org 2>/dev/null || curl -4 -fsS --max-time 10 https://ifconfig.me 2>/dev/null; }

mark_done() { mkdir -p "$(dirname "$STATE")"; touch "$STATE"; grep -qx "$1" "$STATE" || echo "$1" >> "$STATE"; }
is_done()   { [ -f "$STATE" ] && grep -qx "$1" "$STATE"; }

stalwart_py() { python3 "$TOOLS/stalwart.py" --env "$ENV_FILE" --export "$EXPORT_DIR/stalwart" "$@"; }

finish() {
  echo
  if [ "${FIXES:-0}" = 0 ]; then
    mark_done "$STAGE"; printf '  %sStage "%s" done.%s %s\n' "$G" "$STAGE" "$N" "${1:-}"
  else
    printf '  %s%s thing(s) to fix above.%s Fix them, then run this stage again (it is safe to repeat).\n' "$R" "$FIXES" "$N"; exit 1
  fi
}
