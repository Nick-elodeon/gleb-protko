#!/usr/bin/env bash
# Runs from the systemd timer (deploy/install-auto-update.sh): when GitHub Actions has built a newer image of main,
# it is deployed with the usual pull-update.sh (backup, migrations, restart). Nothing changes when the image is the same.
set -euo pipefail
cd "$(dirname "$0")/.."
IMAGE="ghcr.io/nick-elodeon/gleb-protko:latest"
exec 9>/tmp/gleb-protko-auto-update.lock
flock -n 9 || exit 0
# Caddyfile of the repo (already pulled by an earlier deploy) into the running Caddy: a no-op when it is current
bash deploy/sync-caddy.sh || true
# fast deploys (deploy/ship-apply.sh) label the running image: those are the source of truth, a GitHub image must not roll them back
[ -n "$(docker image inspect gleb-protko:latest --format '{{index .Config.Labels "gp.ship"}}' 2>/dev/null || true)" ] && exit 0
docker pull -q "$IMAGE" >/dev/null
NEW="$(docker image inspect "$IMAGE" --format '{{.Id}}')"
CUR="$(docker image inspect gleb-protko:latest --format '{{.Id}}' 2>/dev/null || true)"
[ "$NEW" = "$CUR" ] && exit 0
# a montage is being built in the web process (its job lives in memory): wait for the next run, at most 45 minutes
BUSY="$(docker compose exec -T web node -e "fetch('http://localhost:3000/api/health').then(r=>r.json()).then(j=>console.log(j.busy||0)).catch(()=>console.log(0))" 2>/dev/null || echo 0)"
WAIT_FILE=/tmp/gleb-protko-auto-update.waiting
if [ "${BUSY:-0}" != "0" ]; then
  [ -f "$WAIT_FILE" ] || date +%s > "$WAIT_FILE"
  if [ $(( $(date +%s) - $(cat "$WAIT_FILE") )) -lt 2700 ]; then echo "auto-update: montage running ($BUSY), later"; exit 0; fi
fi
rm -f "$WAIT_FILE"
echo "auto-update: new image $NEW (was ${CUR:-none})"
SUDO_USER="${AUTO_UPDATE_USER:-ubuntu}" bash deploy/pull-update.sh
