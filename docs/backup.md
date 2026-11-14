# Резервные копии и служебные скрипты

Платежи, КП, клиенты и записи живут только в PostgreSQL, поэтому копия обязательна до ввода реальных денег.

**Ежедневный бэкап.** `scripts/backup.sh` делает `pg_dump` в формате custom, проверяет архив, хранит 14 дней и (если задан `BACKUP_S3_URI`, нужен `aws` CLI) копирует в S3. Пример cron на сервере: `15 3 * * * cd /app && DATABASE_URL=... BACKUP_DIR=/var/backups/gp BACKUP_S3_URI=s3://bucket/gp ./scripts/backup.sh`.

**Восстановление** (раз в месяц проверять на пустой базе): `createdb gp_restore && pg_restore --no-owner -d gp_restore backups/gp-YYYYMMDD-HHMMSS.dump`, затем `psql gp_restore -c "select count(*) from payments"`.

**Демо-данные.** Демо-контакты помечены тегом `demo`. `npm run wipe-demo` показывает, что будет удалено; `npm run wipe-demo -- --yes` удаляет только помеченное (контакты без тега не затрагиваются). Для базы, засеянной старой версией seed-demo: сначала `-- --adopt-legacy`.

**Забыли пароль.** На сервере: `npm run reset-password -- user@example.com` (выдаст временный пароль; все сессии этого пользователя перестанут работать).
