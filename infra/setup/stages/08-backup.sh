# Stage 8 "backup" (sudo): installs the backup timers and the after-reboot start order, waits for the default settings, makes the first backup.
#   sudo infra/setup/setup.sh backup
need_root
load_env
USER_NAME="${SUDO_USER:-}"; [ -n "$USER_NAME" ] && [ "$USER_NAME" != root ] || die "run with sudo from your normal user"

step "systemd timers"
for u in office-mail-backup.service office-mail-backup.timer office-mail-backup-check.service office-mail-backup-check.path office-mail-backup-now.path; do
  sed -e "s|__USER__|$USER_NAME|" -e "s|__RUNNER__|$INFRA/backup/runner.py|" -e "s|__SETTINGS__|$INFRA/backup/settings.json|" \
    -e "s|__RUN_NOW__|$INFRA/backup/run-now.json|" \
    "$INFRA/backup/systemd/$u" > "/etc/systemd/system/$u"
done
systemctl daemon-reload
systemctl enable --now office-mail-backup.timer office-mail-backup-check.path >/dev/null 2>&1
systemctl is-active --quiet office-mail-backup.timer && ok "office-mail-backup.timer active (every 5 minutes)" || fix "backup timer not active"

step "Start order after a reboot"
sed -e "s|__INFRA__|$INFRA|" "$INFRA/boot/office-mail-boot.service" > /etc/systemd/system/office-mail-boot.service
systemctl daemon-reload
systemctl enable office-mail-boot.service >/dev/null 2>&1
systemctl is-enabled --quiet office-mail-boot.service && ok "office-mail-boot.service enabled (Postgres first after a reboot)" || fix "office-mail-boot.service not enabled"

step "First backup"
sudo -u "$USER_NAME" python3 "$INFRA/backup/runner.py" --check || true
[ -f "$INFRA/backup/settings.json" ] && ok "settings made: $(python3 -c "import json;s=json.load(open('$INFRA/backup/settings.json'));print(', '.join(l['name']+' → '+l['path'] for l in s['locations']))")"
printf '{"kind": "quick", "requestedBy": "setup script"}\n' > "$INFRA/backup/run-now.json"
chown "$USER_NAME": "$INFRA/backup/run-now.json"
echo "  … backing up (a few minutes on an empty server)"
sudo -u "$USER_NAME" python3 "$INFRA/backup/runner.py" || true
if sudo -u "$USER_NAME" env RESTIC_PASSWORD="$RESTIC_PASSWORD" restic -r "$BACKUP_DIR/restic-repo" snapshots --compact 2>/dev/null | grep -q manual; then
  ok "first backup is in $BACKUP_DIR/restic-repo"
else
  fix "no backup snapshot yet: Admin › Backups › history, or $INFRA/backup/status.json"
fi
# "Back up now" / "Full backup" start right away. Switched on only now: the first backup above is started by hand
# with its own run-now.json, and the watcher must not start a second run at the same time.
systemctl enable --now office-mail-backup-now.path >/dev/null 2>&1
systemctl is-active --quiet office-mail-backup-now.path && ok "office-mail-backup-now.path active (Back up now starts right away)" || fix "office-mail-backup-now.path not active"
note "RESTIC_PASSWORD is in .env – without it no backup can be restored (password manager!)"

finish "Next: infra/setup/setup.sh check"
