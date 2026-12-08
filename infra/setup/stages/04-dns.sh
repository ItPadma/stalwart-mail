# Stage 4 "dns" (sudo, reads the Cloudflare token): DNS records + zone settings, then checks PTR and port 25.
#   sudo infra/setup/setup.sh dns [--fix]      --fix also corrects records that exist with another value
need_root
load_env
IP="$(public_ip)"; [ -n "$IP" ] || die "cannot find this server's public IP"

step "Cloudflare records for $DOMAIN → $IP"
if ! python3 "$TOOLS/cloudflare.py" --domain "$DOMAIN" records --ip "$IP" ${1:+"$1"} > /tmp/cf-records.log 2>&1; then FIXES=$((${FIXES:-0}+1)); fi
sed 's/^/  /' /tmp/cf-records.log

step "Cloudflare zone settings"
python3 "$TOOLS/cloudflare.py" --domain "$DOMAIN" settings | sed 's/^/  /'
note "by hand in Cloudflare (Free plan): Security › WAF managed rules on; one rate-limit rule for /realms/company/login-actions/"

step "Biznet: PTR and port 25"
PTR="$(dig +short -x "$IP" @1.1.1.1 | sed 's/\.$//')"
[ "$PTR" = "mx.$DOMAIN" ] && ok "PTR $IP → mx.$DOMAIN" || fix "PTR of $IP is '${PTR:-none}': set Reverse DNS = mx.$DOMAIN in the Biznet portal"
timeout 10 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null && ok "outgoing port 25 open" || fix "outgoing port 25 blocked: ask Biznet"
note "blacklist: check $IP on https://mxtoolbox.com/blacklists.aspx (listed → ask Biznet for another IP now)"

finish "Next (normal user): infra/setup/setup.sh start"
