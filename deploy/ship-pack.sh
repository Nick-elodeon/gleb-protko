#!/usr/bin/env bash
# Fast deploy, build side: builds the site (with Next's cache, so a repeat build is incremental) and packs what the server needs.
# Usage: bash deploy/ship-pack.sh <build-dir> <out-dir>   (build-dir = a checkout of the commit with node_modules; out-dir gets ship.tgz.part-*)
set -euo pipefail
B="${1:?build dir}"; O="${2:?out dir}"
cd "$B"
SHA="${SHA:-$(git rev-parse HEAD 2>/dev/null || cat .ship-sha)}"
env BUILD_ID="$SHA" NEXT_TELEMETRY_DISABLED=1 NODE_OPTIONS=--max-old-space-size=4500 npm run build
mkdir -p "$O"; rm -f "$O"/ship.tgz*
tar czf "$O/ship.tgz" --exclude=.next/cache .next public package.json package-lock.json next.config.ts tsconfig.json tsconfig.worker.json drizzle.config.ts assets drizzle scripts src deploy
( cd "$O" && split -b 24m -d ship.tgz ship.tgz.part- && echo "$SHA" > ship.sha && ls -la )
