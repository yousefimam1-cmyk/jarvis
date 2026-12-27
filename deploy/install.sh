#!/usr/bin/env bash
# One-time setup of a fresh Ubuntu server. Safe to run again.
# Usage: sudo bash deploy/install.sh [lite|full] [--shared]
# --shared: the server also runs other things, so leave its firewall, SSH and reboot settings alone.
set -euo pipefail
HERE=$(dirname "$(readlink -f "$0")")
# shellcheck source=deploy/lib.sh
. "$HERE/lib.sh"
need_root
SRC=$(dirname "$HERE")
CALLS_CAP_GB=${CALLS_CAP_GB:-10}

shared=0; profile=""
for a in "$@"; do case $a in --shared) shared=1 ;; lite|full) profile=$a ;; *) die "unknown option $a" ;; esac; done
[ "$(envget JARVIS_SHARED)" = 1 ] && shared=1
if [ "$shared" = 0 ] && [ -t 0 ] && [ ! -e "$ROOT/compose.env" ]; then
  read -rp "Does this server also run other things (another tool or site)? [y/N] " answer
  case $answer in y|Y|yes) shared=1 ;; esac
fi

say "Checking the server"
# shellcheck disable=SC1091
. /etc/os-release
[ "$ID" = ubuntu ] || die "this script is for Ubuntu, found $ID"
case $VERSION_ID in 22.04|24.04|26.04) ;; *) echo "warning: untested Ubuntu $VERSION_ID" ;; esac
case $(uname -m) in x86_64|aarch64) ;; *) die "unsupported CPU $(uname -m)" ;; esac
[ -f "$SRC/package.json" ] && [ -f "$SRC/src/index.js" ] || die "bot code not found in $SRC"
ram_mb=$(awk '/^MemTotal/{print int($2/1024)}' /proc/meminfo)
free_gb=$(df -BG --output=avail / | tail -n1 | tr -dc 0-9)
[ "$ram_mb" -ge 850 ] || die "needs at least 1 GB RAM, found ${ram_mb} MB"
[ "$free_gb" -ge 8 ] || die "needs at least 8 GB free disk, found ${free_gb} GB"
[ -n "$profile" ] || { if [ "$ram_mb" -ge 3500 ]; then profile=full; else profile=lite; fi; }
case $profile in
  lite) mem=$((ram_mb < 2000 ? 700 : 1024)) ;;
  full) [ "$ram_mb" -ge 3500 ] || die "full profile needs 4 GB RAM or more"
        mem=$((ram_mb - 1200 > 8192 ? 8192 : ram_mb - 1200)) ;;
  *) die "profile must be lite or full" ;;
esac
echo "Ubuntu $VERSION_ID, $(uname -m), ${ram_mb} MB RAM, ${free_gb} GB free, profile $profile"

if [ "$ram_mb" -lt 3500 ] && [ -z "$(swapon --show=NAME --noheadings)" ]; then
  say "Adding 2 GB swap"
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
fi

say "Installing packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
pkgs=(sqlite3 unattended-upgrades ca-certificates curl)
# A server that already has Docker (also Docker's own docker-ce) keeps it: Ubuntu's packages would replace it.
if docker compose version >/dev/null 2>&1 && docker buildx version >/dev/null 2>&1; then echo "Docker is already installed"; else pkgs+=(docker.io docker-compose-v2 docker-buildx); fi
oracle=0
if grep -qi oraclecloud /sys/class/dmi/id/chassis_asset_tag 2>/dev/null; then oracle=1
elif [ "$shared" = 0 ]; then pkgs+=(ufw); fi
apt-get install -y -q "${pkgs[@]}"
systemctl enable --now docker
curl -fsS -o /dev/null --max-time 20 https://discord.com/api/v10/gateway || die "this server cannot reach discord.com"

say "Firewall (only SSH comes in)"
if [ "$shared" = 1 ]; then
  echo "Shared server: firewall left unchanged. Jarvis itself opens no incoming port."
elif [ "$oracle" = 1 ]; then
  # Oracle says UFW can stop their Ubuntu images from booting; their image already ships iptables rules.
  echo "Oracle Cloud: firewall left as Oracle set it. Current incoming rules:"
  iptables -S INPUT
  echo "Check that only port 22 is accepted here and in the Oracle 'security list'."
else
  ufw default deny incoming >/dev/null
  ufw default allow outgoing >/dev/null
  for port in $(sshd -T 2>/dev/null | awk '$1=="port"{print $2}' | sort -u); do ufw allow "$port/tcp" >/dev/null; done
  ufw --force enable
  ufw status
fi

uid=${SUDO_UID:-0}; gid=${SUDO_GID:-0}
if [ "$uid" = 0 ]; then uid=1000; gid=1000; fi
home=$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)
if [ "$shared" = 1 ]; then
  echo "Shared server: SSH settings left unchanged."
elif [ -s "$home/.ssh/authorized_keys" ]; then
  say "SSH: keys only (password login off)"
  printf 'PasswordAuthentication no\nKbdInteractiveAuthentication no\nPermitRootLogin prohibit-password\n' \
    >/etc/ssh/sshd_config.d/00-jarvis.conf
  if sshd -t; then systemctl reload ssh || true; else rm -f /etc/ssh/sshd_config.d/00-jarvis.conf; fi
else
  echo "No SSH key found for ${SUDO_USER:-root}: password login stays ON. Add your key and run again."
fi

say "Automatic security updates and log limits"
printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' >/etc/apt/apt.conf.d/20auto-upgrades
# 07:00 UTC = 10:00 in Riyadh, when nobody is on a call.
if [ "$shared" = 0 ]; then
  printf 'Unattended-Upgrade::Automatic-Reboot "true";\nUnattended-Upgrade::Automatic-Reboot-Time "07:00";\n' >/etc/apt/apt.conf.d/52jarvis-reboot
fi
mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=200M\n' >/etc/systemd/journald.conf.d/jarvis.conf
systemctl restart systemd-journald

say "Folders"
mkdir -p "$ROOT/releases" "$ROOT/data/calls" "$ROOT/backups"
chmod 755 "$ROOT"
# Disk cap: recordings live in their own fixed-size disk file and cannot fill the server.
if ! mountpoint -q "$ROOT/data/calls" && [ -z "$(ls -A "$ROOT/data/calls")" ]; then
  if [ "$free_gb" -ge $((CALLS_CAP_GB + 8)) ]; then
    fallocate -l "${CALLS_CAP_GB}G" "$ROOT/calls.img"
    mkfs.ext4 -q -F -m 0 "$ROOT/calls.img"
    grep -q "^$ROOT/calls.img " /etc/fstab ||
      echo "$ROOT/calls.img $ROOT/data/calls ext4 loop,nofail,x-systemd.before=docker.service 0 2" >>/etc/fstab
    systemctl daemon-reload
    mount "$ROOT/data/calls"
    rmdir "$ROOT/data/calls/lost+found" 2>/dev/null || true
    echo "Recordings limited to ${CALLS_CAP_GB} GB"
  else
    echo "warning: not enough disk for a ${CALLS_CAP_GB} GB recording cap (set CALLS_CAP_GB smaller and run again)"
  fi
fi
chown "$uid:$gid" "$ROOT/data" "$ROOT/data/calls" "$ROOT/backups"
chmod 750 "$ROOT/data" "$ROOT/backups"
# The SSH user reads recordings over SFTP; data is owned by that same user.

touch "$ROOT/compose.env"
envset JARVIS_PROFILE "$profile"
envset JARVIS_SHARED "$shared"
envset JARVIS_MEM "${mem}m"
envset JARVIS_UID "$uid"
envset JARVIS_GID "$gid"
envset JARVIS_DATA "$ROOT/data"
envset JARVIS_ENV_FILE "$ROOT/.env"
envset JARVIS_TUNNEL_ENV "$ROOT/tunnel.env"
[ -e "$ROOT/.env" ] || (umask 077 && : >"$ROOT/.env")

if [ "$profile" = full ] && [ -f "$SRC/workers/speech/get_models.py" ]; then
  say "Downloading the speech models (about 950 MB, once)"
  mkdir -p "$ROOT/data/models"
  python3 -I "$SRC/workers/speech/get_models.py" "$ROOT/data/models" all || echo "warning: speech models are missing, voice features stay off until you run this again"
  chown -R "$uid:$gid" "$ROOT/data/models"
fi

say "Building the bot (several minutes)"
tag=$(new_release "$SRC")
build_release "$tag"
activate "$tag"
if [ "$profile" = full ]; then
  say "Downloading the speech models (about 950 MB)"
  dc run --rm --no-deps -T bot python3 workers/speech/get_models.py /app/data/models all ||
    echo "warning: models not downloaded, speech stays off. Retry: sudo jarvisctl models"
fi

say "Commands, nightly backup and watchdog"
printf '#!/bin/sh\nexec bash %s/current/deploy/jarvisctl.sh "$@"\n' "$ROOT" >/usr/local/bin/jarvisctl
chmod 755 /usr/local/bin/jarvisctl
unit() { cat >"/etc/systemd/system/$1"; }
unit jarvis-backup.service <<UNIT
[Unit]
Description=Jarvis database backup
[Service]
Type=oneshot
ExecStart=/usr/local/bin/jarvisctl backup
UNIT
unit jarvis-backup.timer <<UNIT
[Unit]
Description=Nightly Jarvis backup
[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
unit jarvis-watchdog.service <<UNIT
[Unit]
Description=Restart Jarvis if it stops responding
[Service]
Type=oneshot
ExecStart=/usr/local/bin/jarvisctl watchdog
UNIT
unit jarvis-watchdog.timer <<UNIT
[Unit]
Description=Jarvis watchdog
[Timer]
OnBootSec=5min
OnUnitActiveSec=2min
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now jarvis-backup.timer jarvis-watchdog.timer

if ! token_is_set; then
  say "Bot token"
  if [ -t 0 ]; then bash "$ROOT/current/deploy/set-token.sh" || true; fi
fi
if token_is_set; then
  dc up -d --no-build
  if wait_healthy; then say "Jarvis is running. Try /status in Discord."; else die "the bot did not stay healthy: run  sudo jarvisctl logs"; fi
else
  say "Installed, not started. Next: sudo jarvisctl token"
fi
