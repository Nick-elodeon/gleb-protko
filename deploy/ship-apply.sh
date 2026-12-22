#!/usr/bin/env bash
# Fast deploy, server side: puts a PRE-BUILT site (ship.tgz made by deploy/ship-pack.sh) on top of the base image — seconds, no
# image pull, no build. Checks: dependencies unchanged (package-lock hash), health after start, automatic rollback if it is not healthy.
# Usage (on the server, as ubuntu): bash deploy/ship-apply.sh /path/to/ship.tgz <git-sha>
set -euo pipefail
cd "$(dirname "$0")/.."
TGZ="${1:?ship.tgz}"; SHA="${2:?git sha}"
D="/home/ubuntu/ship/$SHA"
# the auto-update timer (GitHub image) must not race with this deploy
sudo systemctl stop gleb-protko-auto-update.timer 2>/dev/null || true
trap 'sudo systemctl start gleb-protko-auto-update.timer 2>/dev/null || true' EXIT
rm -rf "$D"; mkdir -p "$D"; tar xzf "$TGZ" -C "$D"
# base image = the last FULL image (dependencies, whisper, ffmpeg); thin layers are always put on it, so the chain never grows
if ! sudo docker image inspect gleb-protko:base >/dev/null 2>&1; then
  sudo docker tag gleb-protko:latest gleb-protko:base
  echo "base image set from the current one"
fi
LOCK_NEW="$(sha256sum "$D/package-lock.json" | cut -c1-16)"
# the lock of the base image is kept in a file next to the ships (written when the base is set: the checkout's lock of that time)
mkdir -p /home/ubuntu/ship
if [ ! -f /home/ubuntu/ship/base.lock ]; then sha256sum package-lock.json | cut -c1-16 > /home/ubuntu/ship/base.lock; fi
LOCK_BASE="$(cat /home/ubuntu/ship/base.lock)"
if [ "$LOCK_NEW" != "$LOCK_BASE" ]; then
  echo "package-lock.json changed since the base image: dependencies need a full image (GitHub build + deploy/pull-update.sh)"; exit 3
fi
cat > "$D/Dockerfile.ship" <<DOCKER
FROM gleb-protko:base
USER root
RUN rm -rf /app/.next /app/src /app/scripts /app/drizzle /app/assets /app/public
COPY .next ./.next
COPY public ./public
COPY package.json package-lock.json next.config.ts tsconfig.json tsconfig.worker.json drizzle.config.ts ./
COPY assets ./assets
COPY drizzle ./drizzle
COPY scripts ./scripts
COPY src ./src
RUN chown -R app /app/.next
USER app
LABEL gp.ship="$SHA"
DOCKER
bash deploy/backup.sh >/dev/null
if sudo docker image inspect gleb-protko:latest >/dev/null 2>&1; then sudo docker tag gleb-protko:latest gleb-protko:previous; fi
sudo docker build -q -f "$D/Dockerfile.ship" -t gleb-protko:latest "$D" >/dev/null
sudo docker compose up -d --no-build >/dev/null 2>&1
for i in $(seq 1 45); do
  GOT="$(sudo docker compose exec -T web sh -c 'cat .next/BUILD_ID; echo; node -e "fetch(\"http://localhost:3000/login\").then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))" && echo UP' 2>/dev/null | tr -d '\n' || true)"
  if [ "$GOT" = "${SHA}UP" ]; then OK=1; break; fi
  sleep 2
done
if [ "${OK:-0}" != "1" ]; then
  echo "NEW VERSION DID NOT START — rolling back"; sudo bash deploy/rollback.sh >/dev/null 2>&1 || true; exit 4
fi
sudo docker image prune -f >/dev/null 2>&1 || true
rm -rf "$D" "$TGZ"
echo "deployed $SHA"
