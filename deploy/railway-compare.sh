#!/usr/bin/env bash
# Step 1 of the Railway → AWS move: copies the OLD Railway database into a separate database «railway_old»
# next to the live one (the live database «gp» is not touched) and prints row counts old vs new per table.
# The Railway connection URL is typed in by the owner (hidden input), never stored in a file or shown.
# Usage: sudo bash deploy/railway-compare.sh
set -euo pipefail
cd "$(dirname "$0")/.."
read -rsp "Вставьте DATABASE_PUBLIC_URL из Railway (Postgres → Variables) и нажмите Enter: " RURL; echo
[ -n "$RURL" ] || { echo "Пусто — ничего не сделано."; exit 1; }
mkdir -p backups
F="backups/railway-$(date +%Y%m%d-%H%M).sql.gz"
echo "Копирую базу Railway…"
docker run --rm -e RURL="$RURL" postgres:18 sh -c 'pg_dump --no-owner --no-acl "$RURL"' | grep -v '^SET transaction_timeout' | gzip > "$F"
unset RURL
echo "Дамп: $F ($(du -h "$F" | cut -f1))"
docker compose exec -T db psql -U gp -d postgres -qc "drop database if exists railway_old" -c "create database railway_old"
gunzip -c "$F" | docker compose exec -T db psql -q -U gp -d railway_old > /dev/null 2>&1 || true
CNT="select table_name, (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from public.%I', table_name), false, true, '')))[1]::text::int as n from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1"
docker compose exec -T db psql -U gp -d railway_old -At -F '|' -c "$CNT" > /tmp/old.cnt
docker compose exec -T db psql -U gp -d gp -At -F '|' -c "$CNT" > /tmp/new.cnt
echo; echo "Таблица | было на Railway | сейчас на AWS  (только где на Railway больше)"
join -t '|' -a1 -e 0 -o 0,1.2,2.2 <(sort /tmp/old.cnt) <(sort /tmp/new.cnt) | awk -F'|' '$2>$3 {print $1" | "$2" | "$3}'
echo; echo "COMPARE_DONE"
