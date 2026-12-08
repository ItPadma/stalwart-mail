# Stage 3 "certs" (sudo): Let's Encrypt certificate for mail., auth. and mx.<domain> through Cloudflare (DNS-01),
# renewed automatically by certbot; Nginx reloads after each renewal.
#   sudo infra/setup/setup.sh certs
need_root
load_env
CF_INI=/root/.secrets/cloudflare.ini

step "Cloudflare API token"
if [ -s "$CF_INI" ]; then
  ok "token file exists ($CF_INI)"
else
  read -r -s -p "  ? Cloudflare API token (Edit zone DNS, zone $DOMAIN): " tok; echo
  [ -n "$tok" ] || die "no token given"
  mkdir -p /root/.secrets; chmod 700 /root/.secrets
  umask 077; printf 'dns_cloudflare_api_token = %s\n' "$tok" > "$CF_INI"; umask 022
  ok "saved to $CF_INI (root only)"
fi
python3 "$TOOLS/cloudflare.py" --domain "$DOMAIN" show >/dev/null && ok "token works for zone $DOMAIN" \
  || die "Cloudflare refused the token or the zone (run: sudo python3 $TOOLS/cloudflare.py --domain $DOMAIN show)"

step "Email for certificate notices"
if [ -z "${ACME_EMAIL:-}" ]; then
  ACME_EMAIL="$(ask 'Your email (not on this server), for expiry notices:')"
  [[ "$ACME_EMAIL" == *@* ]] || die "not an email address"
  set_env ACME_EMAIL "$ACME_EMAIL"
fi
ok "$ACME_EMAIL"

step "certbot"
export DEBIAN_FRONTEND=noninteractive
dpkg -s python3-certbot-dns-cloudflare >/dev/null 2>&1 || apt-get -y -qq install certbot python3-certbot-dns-cloudflare >/dev/null
ok "certbot $(certbot --version 2>&1 | awk '{print $2}')"
CERT="/etc/letsencrypt/live/$DOMAIN/fullchain.pem"
need_new=0
if [ -f "$CERT" ]; then
  for h in mail auth mx; do openssl x509 -noout -ext subjectAltName -in "$CERT" | grep -q "DNS:$h.$DOMAIN" || need_new=1; done
else
  need_new=1
fi
if [ "$need_new" = 1 ]; then
  certbot certonly --dns-cloudflare --dns-cloudflare-credentials "$CF_INI" --dns-cloudflare-propagation-seconds 30 \
    --cert-name "$DOMAIN" -d "mail.$DOMAIN" -d "auth.$DOMAIN" -d "mx.$DOMAIN" \
    -m "$ACME_EMAIL" --agree-tos -n --expand >/tmp/certbot.log 2>&1 \
    && ok "certificate issued" || { fix "certbot failed – last lines:"; tail -12 /tmp/certbot.log; }
fi
[ -f "$CERT" ] && ok "valid until $(openssl x509 -enddate -noout -in "$CERT" | cut -d= -f2)"

HOOK=/etc/letsencrypt/renewal-hooks/deploy/reload-nginx.sh
mkdir -p "$(dirname "$HOOK")"
printf '#!/bin/sh\n# office mail: Nginx picks up a renewed certificate\ncd %s && docker compose exec -T nginx nginx -s reload\n' "$INFRA" > "$HOOK"
chmod 755 "$HOOK" && ok "Nginx reload after each renewal"
systemctl enable --now certbot.timer >/dev/null 2>&1
systemctl is-active --quiet certbot.timer && ok "automatic renewal active (certbot.timer)" || fix "certbot.timer not active"

finish "Next: sudo infra/setup/setup.sh dns"
