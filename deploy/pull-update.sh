#!/usr/bin/env bash
# New version without building on the server: pulls the image GitHub Actions built (.github/workflows/image.yml),
# runs migrations and restarts web/worker. One-time: docker login ghcr.io (see docs/runbooks/deploy-ghcr.md).
# Usage: bash deploy/pull-update.sh [git-sha]   (default: latest)
set -euo pipefail
# Everything lives in main(): bash reads a script lazily, and the `git pull` below may replace this very file; with the whole body
# parsed first, the running copy is the one that finished the pull.
main() {
  cd "$(dirname "$0")/.."
  TAG="${1:-latest}"
  IMAGE="ghcr.io/nick-elodeon/gleb-protko:${TAG}"
  # Code (scripts, compose) is pulled as the login user: root has no GitHub key.
  if [ -n "${SUDO_USER:-}" ]; then sudo -u "$SUDO_USER" git pull --ff-only || true; else git pull --ff-only || true; fi
  bash deploy/backup.sh
  # Текущая версия остаётся рядом как gleb-protko:previous — откат за минуту: sudo bash deploy/rollback.sh
  if docker image inspect gleb-protko:latest >/dev/null 2>&1; then docker tag gleb-protko:latest gleb-protko:previous; fi
  docker pull "$IMAGE"
  docker tag "$IMAGE" gleb-protko:latest
  docker compose up -d --no-build
  # Чистка диска: удаляем только версии старше предыдущей (они копились, 34 ГБ за неделю).
  # Любую старую версию можно вернуть из реестра: sudo bash deploy/pull-update.sh <git-sha>
  KEEP="$(docker image inspect gleb-protko:latest --format '{{.Id}}') $(docker image inspect gleb-protko:previous --format '{{.Id}}' 2>/dev/null || true)"
  for id in $(docker images --no-trunc -q ghcr.io/nick-elodeon/gleb-protko | sort -u); do
    case " $KEEP " in *" $id "*) ;; *) docker rmi -f "$id" >/dev/null 2>&1 || true ;; esac
  done
  docker image prune -f >/dev/null 2>&1 || true  # только «висячие» слои без имени
  bash deploy/webhooks.sh || true
  # Caddyfile from the repo (second domain etc.): fresh process, so a self-updating script is no problem
  bash deploy/sync-caddy.sh || true
  docker compose ps
  echo "deployed $(docker image inspect "$IMAGE" --format '{{index .RepoDigests 0}}')"
}
main "$@"
exit $?
