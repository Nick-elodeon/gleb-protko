# Обновление без сборки на сервере

Образ собирает GitHub Actions при каждом пуше в `main` (вкладка Actions → «image», ~10 минут).
Сервер только скачивает готовый образ — 2–3 минуты, панель не тормозит.

## Один раз
1. GitHub → Settings → Developer settings → Personal access tokens → Fine-grained или classic с правом **read:packages**.
2. На сервере: `docker login ghcr.io -u Nick-elodeon` и вставить токен (не в чат).
   Через sudo: `sudo docker login ghcr.io -u Nick-elodeon`.

## Каждое обновление
`cd ~/gleb-protko && sudo bash deploy/pull-update.sh` — после того как в Actions «image» стал зелёным.
Откат: `sudo bash deploy/pull-update.sh <sha прошлого коммита>`.

Старый путь со сборкой на сервере (`deploy/update.sh`) остаётся запасным.
