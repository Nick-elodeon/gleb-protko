#!/usr/bin/env bash
# One-time: the server checks every 5 minutes for a new build of main and deploys it by itself.
# Off: sudo systemctl disable --now gleb-protko-auto-update.timer   Log: journalctl -u gleb-protko-auto-update -n 50
set -euo pipefail
DIR="$(cd "$(dirname "$0")/.." && pwd)"
USER_NAME="${SUDO_USER:-ubuntu}"
cat > /etc/systemd/system/gleb-protko-auto-update.service <<UNIT
[Unit]
Description=Gleb Protko: deploy a new image of main when there is one
After=docker.service network-online.target
[Service]
Type=oneshot
Environment=AUTO_UPDATE_USER=${USER_NAME}
ExecStart=/usr/bin/bash ${DIR}/deploy/auto-update.sh
UNIT
cat > /etc/systemd/system/gleb-protko-auto-update.timer <<UNIT
[Unit]
Description=Gleb Protko: check for a new image every 5 minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=5min
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now gleb-protko-auto-update.timer
systemctl list-timers gleb-protko-auto-update.timer --no-pager | head -3
echo "auto-update on"
