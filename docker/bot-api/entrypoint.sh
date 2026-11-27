#!/bin/bash
# Starts the file service and `telegram-bot-api --local`. If either dies the container exits (the platform restarts it).
set -eu
: "${TELEGRAM_API_ID:?set TELEGRAM_API_ID (my.telegram.org)}"
: "${TELEGRAM_API_HASH:?set TELEGRAM_API_HASH (my.telegram.org)}"
: "${FILE_SERVICE_TOKEN:?set FILE_SERVICE_TOKEN (the worker sends it as a bearer token)}"
node /srv/files.mjs &
FILES_PID=$!
telegram-bot-api --local --api-id="$TELEGRAM_API_ID" --api-hash="$TELEGRAM_API_HASH" \
  --dir="$BOT_API_DIR" --http-port="$BOT_API_PORT" --max-webhook-connections=40 &
API_PID=$!
trap 'kill $FILES_PID $API_PID 2>/dev/null || true' TERM INT
wait -n $FILES_PID $API_PID
exit 1
