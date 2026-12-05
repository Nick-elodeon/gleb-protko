#!/usr/bin/env bash
# Runs from the systemd timer (deploy/install-auto-update.sh): when GitHub Actions has built a newer image of main,
# it is deployed with the usual pull-update.sh (backup, migrations, restart). Nothing changes when the image is the same.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="ghcr.io/nick-elodeon/gleb-protko:latest"
exec 9>/tmp/gleb-protko-auto-update.lock
flock -n 9 || exit 0
docker pull -q "$IMAGE" >/dev/null
NEW="$(docker image inspect "$IMAGE" --format '{{.Id}}')"
CUR="$(docker image inspect gleb-protko:latest --format '{{.Id}}' 2>/dev/null || true)"
[ "$NEW" = "$CUR" ] && exit 0
echo "auto-update: new image $NEW (was ${CUR:-none})"
SUDO_USER="${AUTO_UPDATE_USER:-ubuntu}" bash deploy/pull-update.sh
