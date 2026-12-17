#!/usr/bin/env bash
# Defensive authorization check for office-email admin-api.
# Verifies that protected endpoints reject unauthenticated callers (401),
# reject invalid tokens (401), block internal mta-hook externally (404),
# and (when USER_TOKEN is provided) reject regular staff on admin routes (403).
#
# Usage:
#   BASE=https://mail.company.test ./infra/scripts/authz-test.sh
#   BASE=https://mail.company.test USER_TOKEN="<staff-jwt>" ./infra/scripts/authz-test.sh
#   BASE=https://mail.company.test USER_TOKEN="<staff-jwt>" OTHER_ACCOUNT_ID="c" ./infra/scripts/authz-test.sh
set -euo pipefail

BASE="${BASE:-https://mail.company.test}"
HOST_HEADER="${HOST_HEADER:-}"
fail=0

curl_code() {
  if [ -n "$HOST_HEADER" ]; then
    curl -sk -o /dev/null -w '%{http_code}' -H "Host: $HOST_HEADER" "$@"
  else
    curl -sk -o /dev/null -w '%{http_code}' "$@"
  fi
}

expect() {
  local want="$1" label="$2"; shift 2
  local got
  got="$(curl_code "$@")"
  if [ "$got" = "$want" ]; then
    printf '  OK    %s -> %s\n' "$label" "$got"
  else
    printf '  FAIL  %s -> got %s (wanted %s)\n' "$label" "$got" "$want"
    fail=1
  fi
}

echo "Checking $BASE ..."

# 1. Public health check works; internal MTA hook is blocked at Nginx
expect 200 "GET  /admin-api/health (public)" "$BASE/admin-api/health"
expect 404 "POST /admin-api/mta-hook (blocked externally)" -X POST "$BASE/admin-api/mta-hook"

# 2. Unauthenticated requests must get 401
for path in /staff /shared/mailboxes /quarantine /backups /archive /monitoring /audit /officebox/policy; do
  expect 401 "GET  /admin-api$path (no token)" "$BASE/admin-api$path"
done

# 3. Invalid bearer tokens must get 401
expect 401 "GET  /admin-api/staff (bad token)" -H "Authorization: Bearer invalid-token" "$BASE/admin-api/staff"
expect 401 "GET  /admin-api/officebox/policy (bad token)" -H "Authorization: Bearer wrong-token" "$BASE/admin-api/officebox/policy"

# 4. Regular staff token (optional) must get 403 on all admin routes
if [ -n "${USER_TOKEN:-}" ]; then
  for path in /staff /shared/mailboxes /quarantine /backups /archive /monitoring /audit; do
    expect 403 "GET  /admin-api$path (normal staff)" -H "Authorization: Bearer $USER_TOKEN" "$BASE/admin-api$path"
  done

  # 5. JMAP cross-account IDOR check (optional, read-only): must reject another user's accountId
  if [ -n "${OTHER_ACCOUNT_ID:-}" ]; then
    resp="$(curl -sk -w '\n%{http_code}' -X POST \
      -H "Authorization: Bearer $USER_TOKEN" \
      -H "Content-Type: application/json" \
      -d "{\"using\":[\"urn:ietf:params:jmap:core\",\"urn:ietf:params:jmap:mail\"],\"methodCalls\":[[\"Mailbox/get\",{\"accountId\":\"$OTHER_ACCOUNT_ID\"},\"0\"]]}" \
      "$BASE/jmap/")"
    code="${resp##*$'\n'}"
    body="${resp%$'\n'*}"
    if [ "$code" = "200" ] && echo "$body" | grep -qE '"accountNotFound"|"forbidden"'; then
      printf '  OK    POST /jmap/ Mailbox/get (other accountId=%s blocked)\n' "$OTHER_ACCOUNT_ID"
    else
      printf '  FAIL  POST /jmap/ Mailbox/get (other accountId=%s) -> HTTP %s: %s\n' "$OTHER_ACCOUNT_ID" "$code" "${body:0:120}"
      fail=1
    fi
  else
    echo "  NOTE  OTHER_ACCOUNT_ID not set — skipped JMAP cross-account IDOR check"
  fi
else
  echo "  NOTE  USER_TOKEN not set — skipped 403 normal-staff role checks"
fi

[ "$fail" = 0 ] && echo "All authorization checks passed." || echo "One or more authorization checks FAILED."
exit "$fail"
