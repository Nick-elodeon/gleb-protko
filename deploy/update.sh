#!/usr/bin/env bash
# После правки .env или новой версии кода: пересборка, миграции, перезапуск без потери данных.
set -euo pipefail
cd "$(dirname "$0")/.."
bash deploy/backup.sh
docker compose build
docker compose up -d
bash deploy/webhooks.sh || true
docker compose ps
