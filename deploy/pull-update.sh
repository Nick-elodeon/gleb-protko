#!/usr/bin/env bash
# New version without building on the server: pulls the image GitHub Actions built (.github/workflows/image.yml),
# runs migrations and restarts web/worker. One-time: docker login ghcr.io (see docs/runbooks/deploy-ghcr.md).
# Usage: bash deploy/pull-update.sh [git-sha]   (default: latest)
set -euo pipefail
cd "$(dirname "$0")/.."
TAG="${1:-latest}"
IMAGE="ghcr.io/nick-elodeon/gleb-protko:${TAG}"
# Code (scripts, compose) is pulled as the login user: root has no GitHub key.
if [ -n "${SUDO_USER:-}" ]; then sudo -u "$SUDO_USER" git pull --ff-only || true; else git pull --ff-only || true; fi
bash deploy/backup.sh
docker pull "$IMAGE"
docker tag "$IMAGE" gleb-protko:latest
docker compose up -d --no-build
docker image prune -af >/dev/null 2>&1 || true  # старые образы от прошлых обновлений забивали диск (34 ГБ за неделю)
bash deploy/webhooks.sh || true
docker compose ps
echo "deployed $(docker image inspect "$IMAGE" --format '{{index .RepoDigests 0}}')"
