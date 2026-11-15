#!/bin/sh
# Railway / any PaaS: one container runs migrations, first-time seed, the worker and the web app.
set -e
export AUTH_SECRET="${AUTH_SECRET:-$(printf %s "$DATABASE_URL" | sha256sum | cut -c1-64)}"
[ -n "$RAILWAY_PUBLIC_DOMAIN" ] && export APP_URL="${APP_URL:-https://$RAILWAY_PUBLIC_DOMAIN}"
# Production refuses STORAGE_DRIVER=local (files on an ephemeral disk). Until an S3 bucket is configured on this service,
# keep the deploy alive but say it loudly in the log; set STORAGE_DRIVER=s3 + S3_* and this branch is skipped.
# A Railway volume makes the local disk persistent: store files on it.
if [ -n "$RAILWAY_VOLUME_MOUNT_PATH" ] && [ "${STORAGE_DRIVER:-local}" != "s3" ]; then
  export STORAGE_LOCAL_DIR="${STORAGE_LOCAL_DIR:-$RAILWAY_VOLUME_MOUNT_PATH}"
  export STORAGE_LOCAL_OK=1
  mkdir -p "$STORAGE_LOCAL_DIR" 2>/dev/null || true
  [ -w "$STORAGE_LOCAL_DIR" ] || echo "!! Том $STORAGE_LOCAL_DIR недоступен для записи: задайте RAILWAY_RUN_UID=0" >&2
  echo "✓ файлы хранятся на томе $STORAGE_LOCAL_DIR"
fi
if [ "${STORAGE_DRIVER:-local}" != "s3" ] && [ -z "$STORAGE_LOCAL_OK" ]; then
  echo "!! STORAGE_DRIVER=local: файлы хранятся на диске контейнера и пропадут при новом деплое. Подключите S3 (docs/backup.md)." >&2
  export STORAGE_LOCAL_OK=1
fi
npm run -s db:migrate
npm run -s seed
[ "$DEMO_DATA" = "1" ] && DEMO_ONCE=1 ALLOW_DEMO=1 npm run -s seed:demo || true
npm run -s worker &
exec node node_modules/next/dist/bin/next start -p "${PORT:-3000}" -H 0.0.0.0
