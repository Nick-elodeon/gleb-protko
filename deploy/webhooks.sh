#!/usr/bin/env bash
# Регистрирует вебхуки Telegram-ботов по токенам из .env. Можно запускать сколько угодно раз.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
hook() { # token url secret
  [[ -n "$1" ]] || return 0
  curl -fsS "https://api.telegram.org/bot$1/setWebhook" -d "url=$2" -d "secret_token=$3" -d 'allowed_updates=["message","callback_query"]' >/dev/null \
    && echo "  Telegram-вебхук: $2" || echo "  Не удалось поставить вебхук: $2"
}
hook "${TELEGRAM_BOT_TOKEN:-}" "$APP_URL/api/telegram/webhook" "${TELEGRAM_WEBHOOK_SECRET:-}"
hook "${TG_CLIENT_BOT_POLAR:-}" "$APP_URL/api/webhooks/tg-polar" "${WEBHOOK_KEY:-}"
hook "${TG_CLIENT_BOT_HOMESTORY:-}" "$APP_URL/api/webhooks/tg-homestory" "${WEBHOOK_KEY:-}"
echo
echo "Адреса для Meta (WhatsApp, Instagram Direct, лид-формы):"
echo "  Callback URL: $APP_URL/api/webhooks/meta"
echo "  Verify token: ${META_WEBHOOK_VERIFY_TOKEN:-<не задан>}"
echo "Postmark inbound: $APP_URL/api/webhooks/email?key=${WEBHOOK_KEY:-}"
echo "Altegio webhook:  $APP_URL/api/webhooks/altegio?key=${WEBHOOK_KEY:-}"
