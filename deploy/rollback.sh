#!/usr/bin/env bash
# Откат на предыдущую версию сайта (её оставляет deploy/pull-update.sh). База не трогается:
# миграции только добавляют, старый код с новой схемой работает. Данные — из бэкапа: см. deploy/backup.sh.
set -euo pipefail
cd "$(dirname "$0")/.."
docker image inspect gleb-protko:previous >/dev/null 2>&1 || { echo "предыдущей версии нет — откат из реестра: bash deploy/pull-update.sh <git-sha>"; exit 1; }
CUR="$(docker image inspect gleb-protko:latest --format '{{.Id}}')"
docker tag gleb-protko:previous gleb-protko:latest
docker tag "$CUR" gleb-protko:previous   # вернуться обратно — тот же скрипт ещё раз
docker compose up -d --no-build
docker compose ps
