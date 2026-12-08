# Stage 9 "check" (normal user): the full go-live check. Read-only; run it any time.
#   infra/setup/setup.sh check
load_env
"$INFRA/scripts/golive-check.sh" > /tmp/golive-check.log 2>&1 || true
cat /tmp/golive-check.log
grep -q "FIX" /tmp/golive-check.log && FIXES=$(grep -c "FIX" /tmp/golive-check.log)
finish "Then the tests in the manual (Overview › After the script) and the pilot."
