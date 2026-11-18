#!/usr/bin/env bash
# Gleb Protko: установка на чистый Ubuntu 22.04/24.04 одной командой.
#   sudo bash deploy/install.sh panel.example.lv gleb@example.lv
# Повторный запуск безопасен: .env и база не перезаписываются.
set -euo pipefail

DOMAIN="${1:-}"; OWNER_EMAIL="${2:-}"
if [[ -z "$DOMAIN" || -z "$OWNER_EMAIL" ]]; then
  echo "Использование: sudo bash deploy/install.sh <домен> <email владельца>"; exit 1
fi
[[ $EUID -eq 0 ]] || { echo "Запустите через sudo"; exit 1; }
cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
rnd() { openssl rand -hex "$1"; }

echo "→ 1/6 Docker"
if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
docker compose version >/dev/null

echo "→ 2/6 Файрвол (22, 80, 443)"
if command -v ufw >/dev/null; then ufw allow 22/tcp >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null || true; fi

echo "→ 3/6 Настройки (.env)"
if [[ ! -f .env ]]; then
  PGPASS="$(rnd 16)"
  cp .env.example .env
  set_env() { if grep -q "^$1=" .env; then sed -i "s#^$1=.*#$1=$2#" .env; else echo "$1=$2" >> .env; fi; }
  set_env DOMAIN "$DOMAIN"
  set_env APP_URL "https://$DOMAIN"
  set_env POSTGRES_PASSWORD "$PGPASS"
  set_env DATABASE_URL "postgres://gp:$PGPASS@db:5432/gp"
  set_env AUTH_SECRET "$(rnd 32)"
  set_env ENCRYPTION_KEY "$(rnd 32)"
  set_env WEBHOOK_KEY "$(rnd 24)"
  set_env TELEGRAM_WEBHOOK_SECRET "$(rnd 24)"
  set_env META_WEBHOOK_VERIFY_TOKEN "$(rnd 16)"
  set_env STORAGE_DRIVER "${STORAGE_DRIVER:-local}"
  # Один сервер с постоянным диском: файлы лежат в docker-томе storage (см. src/lib/storage.ts). Для S3 задайте STORAGE_DRIVER=s3 и уберите это.
  [[ "${STORAGE_DRIVER:-local}" == "local" ]] && set_env STORAGE_LOCAL_OK 1
  chmod 600 .env
  echo "  .env создан. Ключи сервисов впишите в него позже (nano .env) и запустите deploy/update.sh"
else
  echo "  .env уже есть, оставляю как есть"
fi

echo "→ 4/6 Сборка и запуск (5–10 минут при первом запуске)"
docker compose build
docker compose up -d

echo "→ 5/6 Ждём, пока панель ответит"
for i in $(seq 1 60); do
  if docker compose exec -T web node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then break; fi
  sleep 5
done

echo "→ 6/6 Владелец и вебхуки"
if [[ ! -f .owner-created ]]; then
  OWNER_PASSWORD="$(rnd 9)"
  docker compose run --rm -e OWNER_EMAIL="$OWNER_EMAIL" -e OWNER_NAME="Глеб" -e OWNER_PASSWORD="$OWNER_PASSWORD" migrate npm run -s seed
  touch .owner-created
  echo
  echo "  Вход: https://$DOMAIN"
  echo "  Email: $OWNER_EMAIL"
  echo "  Пароль: $OWNER_PASSWORD   (смените в Настройках после входа)"
fi
bash deploy/webhooks.sh || true

# Ежедневный бэкап базы в 03:30, хранится 14 дней
CRON="30 3 * * * cd $APP_DIR && bash deploy/backup.sh >> $APP_DIR/backups/backup.log 2>&1"
mkdir -p backups
( crontab -l 2>/dev/null | grep -v "deploy/backup.sh"; echo "$CRON" ) | crontab -
echo
echo "Готово. Если сайт не открывается сразу, подождите пару минут: Caddy получает сертификат."
