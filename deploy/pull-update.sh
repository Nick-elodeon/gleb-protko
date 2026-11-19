#!/usr/bin/env bash
# New version without building on the server: pulls the image GitHub Actions built (.github/workflows/image.yml),
# runs migrations and restarts web/worker. One-time: docker login ghcr.io (see docs/runbooks/deploy-ghcr.md).
# Usage: bash deploy/pull-update.sh [git-sha]   (default: latest)
set -euo pipefail
cd "$(dirname "$0")/.."
TAG="${1:-latest}"
IMAGE="ghcr.io/nick-elodeon/gleb-protko:${TAG}"
git pull --ff-only || true
bash deploy/backup.sh
docker pull "$IMAGE"
docker tag "$IMAGE" gleb-protko:latest
docker compose up -d --no-build
bash deploy/webhooks.sh || true
docker compose ps
echo "deployed $(docker image inspect "$IMAGE" --format '{{index .RepoDigests 0}}')"
