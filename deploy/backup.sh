#!/usr/bin/env bash
# Бэкап базы в ./backups (14 последних). Восстановление:
#   gunzip -c backups/gp-<дата>.sql.gz | docker compose exec -T db psql -U gp -d gp
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p backups
F="backups/gp-$(date +%Y%m%d-%H%M).sql.gz"
docker compose exec -T db pg_dump -U gp -d gp | gzip > "$F"
ls -1t backups/gp-*.sql.gz | tail -n +15 | xargs -r rm --
echo "Бэкап: $F"
