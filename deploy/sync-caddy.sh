#!/usr/bin/env bash
# Puts the Caddyfile from the repo into the running Caddy. `git pull` replaces the file (new inode), and a single-file bind mount
# keeps showing the OLD one, so `caddy reload` alone would reload stale text: the container is recreated instead (certificates live
# in the `caddy` volume; downtime about a second). The new file is validated first: if it is invalid the running Caddy is left alone.
# Separate file on purpose: pull-update.sh / auto-update.sh call it as a fresh process, so it is safe even when they update themselves.
# Usage: bash deploy/sync-caddy.sh   (no-op when the container already runs the same file)
set -euo pipefail
cd "$(dirname "$0")/.."
sync_caddy() {
  [ -f Caddyfile ] || return 0
  local host live
  host="$(sha256sum Caddyfile | cut -d' ' -f1)"
  live="$(docker compose exec -T caddy sha256sum /etc/caddy/Caddyfile 2>/dev/null | cut -d' ' -f1 || true)"
  if [ "$host" = "$live" ]; then echo "caddy: Caddyfile is current"; return 0; fi
  if ! docker compose run --rm --no-deps -T --entrypoint caddy caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1; then
    echo "caddy: the new Caddyfile does not validate (two equal addresses? set EXTRA_DOMAIN in .env); the running Caddy is left as is" >&2
    return 1
  fi
  docker compose up -d --no-deps --force-recreate caddy
  echo "caddy: recreated with the new Caddyfile"
}
sync_caddy
