#!/bin/bash
# Двойной клик: запускает Gleb Protko на этом Mac по адресу http://localhost:3000
cd "$(dirname "$0")" || exit 1
[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 20 ]; then
  echo "Нужен Node.js 20 или новее. Открываю nodejs.org — установите LTS и запустите этот файл снова."
  open "https://nodejs.org/"
  read -r -p "Нажмите Enter, чтобы закрыть"
  exit 1
fi
if [ ! -d node_modules ]; then echo "Первая установка, 2–4 минуты…"; npm install --no-audit --no-fund || { read -r -p "Ошибка установки. Enter — закрыть"; exit 1; }; fi
if [ ! -f .next/BUILD_ID ]; then echo "Сборка панели, около минуты…"; npm run build || { read -r -p "Ошибка сборки. Enter — закрыть"; exit 1; }; fi
npm run local
