#!/usr/bin/env bash
# Office mail – checks after the start and on day 1. Run from infra/:   ./scripts/golive-check.sh
# Read-only: changes nothing.
set -uo pipefail
cd "$(dirname "$0")/.."
set -a; . ./.env; set +a
D="$DOMAIN"
ok()  { printf '  \033[32mOK\033[0m    %s\n' "$*"; }
bad() { printf '  \033[31mFIX\033[0m   %s\n' "$*"; }
note(){ printf '  \033[33mNOTE\033[0m  %s\n' "$*"; }
IP=$(curl -4 -fsS --max-time 10 https://ifconfig.me || curl -4 -fsS --max-time 10 https://api.ipify.org || echo "?")
echo "Server public IP: $IP"

echo "1. Containers"
docker compose ps --format '{{.Service}} {{.State}} {{.Health}}' | while read -r s st h; do
  [ "$st" = running ] && ok "$s running ${h:+($h)}" || bad "$s $st"
done

echo "2. DNS"
A_MX=$(dig +short A "mx.$D" @1.1.1.1 | tail -1)
[ "$A_MX" = "$IP" ] && ok "mx.$D → $IP (grey cloud)" || bad "mx.$D points to '$A_MX', expected $IP (and grey cloud)"
dig +short MX "$D" @1.1.1.1 | grep -q "mx.$D" && ok "MX $D → mx.$D" || bad "MX record of $D does not point to mx.$D"
PTR=$(dig +short -x "$IP" @1.1.1.1 | sed 's/\.$//')
[ "$PTR" = "mx.$D" ] && ok "PTR $IP → mx.$D" || bad "PTR of $IP is '$PTR', expected mx.$D (Biznet portal)"
dig +short TXT "$D" @1.1.1.1 | grep -q "v=spf1" && ok "SPF record" || bad "SPF record missing"
dig +short TXT "_dmarc.$D" @1.1.1.1 | grep -q "v=DMARC1" && ok "DMARC record" || bad "DMARC record missing"
note "DKIM: check the record names shown in Stalwart (Domains › $D › DNS records) exist in Cloudflare"
for h in mail auth; do
  dig +short A "$h.$D" @1.1.1.1 | grep -q "^$IP$" && bad "$h.$D shows the real IP: switch it to Proxied (orange cloud)" || ok "$h.$D hidden behind Cloudflare"
done

echo "3. Outgoing port 25 (Biznet)"
if timeout 10 bash -c 'exec 3<>/dev/tcp/gmail-smtp-in.l.google.com/25' 2>/dev/null; then ok "can reach Gmail on port 25"; else bad "outgoing port 25 blocked: ask Biznet"; fi

echo "4. Web addresses"
for u in "https://mail.$D/" "https://auth.$D/realms/company/.well-known/openid-configuration" "https://mail.$D/.well-known/jmap"; do
  c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$u"); [[ "$c" =~ ^(200|401)$ ]] && ok "$u ($c)" || bad "$u answered $c"
done

echo "5. Mail ports (certificate for mx.$D)"
for p in 465 993; do
  sub=$(echo | timeout 10 openssl s_client -connect "mx.$D:$p" -servername "mx.$D" 2>/dev/null | openssl x509 -noout -subject -enddate 2>/dev/null | tr '\n' ' ')
  echo "$sub" | grep -q "mx.$D" && ok "port $p: $sub" || bad "port $p: no valid certificate for mx.$D ($sub)"
done
b=$(timeout 10 bash -c "exec 3<>/dev/tcp/127.0.0.1/25; head -1 <&3" 2>/dev/null)
echo "$b" | grep -q "mx.$D" && ok "port 25 banner: $b" || bad "port 25 banner '$b' should name mx.$D (Stalwart server hostname)"

echo "6. Certificates expiry"
END=$(openssl x509 -enddate -noout -in "/etc/letsencrypt/live/$D/fullchain.pem" 2>/dev/null | cut -d= -f2)
[ -n "$END" ] && ok "nginx certificate until $END" || bad "nginx certificate missing"
systemctl is-active --quiet certbot.timer && ok "automatic renewal (certbot.timer) active" || bad "certbot.timer not active"

echo "7. Backups and disks"
systemctl is-active --quiet office-mail-backup.timer && ok "backup timer active" || bad "office-mail-backup.timer not active"
df -h "$STALWART_DIR" "$BACKUP_DIR" "$ARCHIVE_DIR" / | sed 's/^/        /'

echo "8. Blacklist"
note "open https://mxtoolbox.com/blacklists.aspx and check $IP (public DNS resolvers can't query Spamhaus reliably)"
