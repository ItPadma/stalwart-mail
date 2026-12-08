# Stage 1 "base" (sudo): packages, Docker, timezone, automatic security updates; optional data disk.
#   sudo infra/setup/setup.sh base                 everything except the disk
#   sudo infra/setup/setup.sh base --disk /dev/vdb also formats (only if empty) and mounts the data disk at /data
need_root
USER_NAME="${SUDO_USER:-}"
[ -n "$USER_NAME" ] && [ "$USER_NAME" != root ] || die "run it with sudo from your normal user (not as root)"

step "Server user"
[ "$(id -u "$USER_NAME")" = 1000 ] && ok "$USER_NAME is uid 1000" \
  || note "$USER_NAME is uid $(id -u "$USER_NAME"), not 1000: archive backups need uid 1000 (manual: Stage 1)"

step "Time zone and packages"
timedatectl set-timezone Asia/Jakarta && ok "time zone Asia/Jakarta ($(date +%H:%M))"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get -y -qq full-upgrade >/dev/null
apt-get -y -qq install ca-certificates curl git restic dnsutils swaks unattended-upgrades python3 openssl >/dev/null \
  && ok "packages: git restic dig swaks python3 unattended-upgrades"
dpkg-reconfigure -f noninteractive unattended-upgrades >/dev/null 2>&1 && ok "automatic security updates on"

step "Docker"
if command -v docker >/dev/null && docker compose version >/dev/null 2>&1; then
  ok "already installed: $(docker --version | cut -d, -f1), compose $(docker compose version --short)"
else
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${UBUNTU_CODENAME:-$VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -qq
  apt-get -y -qq install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin >/dev/null
  ok "installed: $(docker --version | cut -d, -f1)"
fi
usermod -aG docker "$USER_NAME" && ok "$USER_NAME in the docker group (log out and in once)"
systemctl enable --now docker >/dev/null 2>&1

if [ "${1:-}" = "--disk" ]; then
  DISK="${2:-}"
  step "Data disk $DISK → /data"
  [ -b "$DISK" ] || die "$DISK is not a disk. Look with: lsblk"
  ROOTDISK="/dev/$(lsblk -no PKNAME "$(findmnt -no SOURCE /)" 2>/dev/null)"
  [ "$DISK" != "$ROOTDISK" ] || die "$DISK is the system disk"
  if findmnt -rn -S "$DISK" >/dev/null; then
    ok "$DISK already mounted at $(findmnt -rno TARGET -S "$DISK")"
  else
    FS="$(blkid -s TYPE -o value "$DISK" || true)"
    if [ -z "$FS" ]; then
      lsblk "$DISK"
      confirm "Format $DISK as ext4? Everything on it is erased" || die "stopped, nothing changed"
      mkfs.ext4 -q -L maildata "$DISK" && ok "formatted"
    else
      note "$DISK already has a $FS file system: not formatted, only mounted"
    fi
    UUID="$(blkid -s UUID -o value "$DISK")"
    mkdir -p /data
    grep -q "$UUID" /etc/fstab || echo "UUID=$UUID /data ${FS:-ext4} defaults,nofail 0 2" >> /etc/fstab
    systemctl daemon-reload; mount -a
    findmnt /data >/dev/null && ok "/data mounted ($(df -h --output=size /data | tail -1 | tr -d ' '))" || fix "/data not mounted: check /etc/fstab"
  fi
else
  findmnt /data >/dev/null && ok "/data is mounted ($(df -h --output=size,avail /data | tail -1))" \
    || note "/data is not a separate disk yet (run again with --disk /dev/vdb, or leave it on the system disk)"
fi

step "SSH"
if grep -qE '^\s*PasswordAuthentication\s+no' /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf 2>/dev/null; then
  ok "password login over SSH is off"
else
  note "password login over SSH still on. After your SSH key works: Manual › Stage 1 › SSH"
fi

finish "Log out and in once (docker group), then: infra/setup/setup.sh config"
