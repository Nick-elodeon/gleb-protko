#!/bin/sh
# Railway / any PaaS: one container runs migrations, first-time seed, the worker and the web app.
set -e
# Critic P0-5 (softened): AUTH_SECRET should be set explicitly. If it is not, keep the old behaviour (derive it from DATABASE_URL,
# the same value as before, so existing sessions, tokens and 2FA secrets stay readable) and say so loudly. boot-check only warns
# unless STRICT_BOOT=1, which refuses to start in that state.
if [ -z "$AUTH_SECRET" ]; then
  export AUTH_SECRET="$(printf %s "$DATABASE_URL" | sha256sum | cut -c1-64)"
  export AUTH_SECRET_DERIVED=1
  echo "!! ВНИМАНИЕ: AUTH_SECRET не задан, ключ выведен из DATABASE_URL (как раньше). Задайте AUTH_SECRET явно (то же значение), затем STRICT_BOOT=1." >&2
fi
npm run -s boot-check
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
# Critic P0-1: the worker runs under a supervisor. A crash no longer leaves the container without background jobs:
# it is restarted with a backoff (5 s doubling to 5 min; reset after 10 min of healthy work). The web process watches the
# worker heartbeat (/api/health → 503, owner alert), so a worker that hangs or keeps crashing is visible.
supervise_worker() {
  set +e
  delay=5
  while true; do
    started=$(date +%s)
    npm run -s worker
    code=$?
    ran=$(( $(date +%s) - started ))
    [ "$ran" -ge 600 ] && delay=5
    echo "!! [supervisor] воркер завершился (код $code) через ${ran} с, перезапуск через ${delay} с" >&2
    sleep "$delay"
    delay=$(( delay * 2 )); [ "$delay" -gt 300 ] && delay=300
  done
}
supervise_worker &
exec node node_modules/next/dist/bin/next start -p "${PORT:-3000}" -H 0.0.0.0
