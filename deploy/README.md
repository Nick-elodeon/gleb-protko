# Установка на сервер

Нужно: VPS с Ubuntu 22.04 или 24.04 (2 vCPU, 4 ГБ RAM, например Hetzner CX22 за ~5 €/мес) и домен, A-запись которого указывает на IP сервера.

```bash
# на своём компьютере
scp gleb-protko.zip root@<IP>:/opt/
# на сервере
ssh root@<IP>
cd /opt && apt-get install -y unzip && unzip gleb-protko.zip -d gleb-protko && cd gleb-protko
sudo bash deploy/install.sh panel.homestory-riga.com gleb@example.lv
```

Скрипт ставит Docker, генерирует все секреты в `.env`, собирает и запускает панель с HTTPS, создаёт владельца и печатает пароль, ставит ежедневный бэкап базы в 03:30.

Дальше:

1. `nano .env` — вписать ключи по мере появления (Claude, Telegram, WhatsApp, Instagram, Altegio, Meta Ads, Postmark). Список и где их взять — в основном README.
2. `bash deploy/update.sh` — применить: бэкап, пересборка, перезапуск, регистрация вебхуков Telegram.
3. `bash deploy/webhooks.sh` — напечатает адреса и токен для настройки вебхуков в Meta, Postmark и Altegio.

Полезное:

- Логи: `docker compose logs -f web worker`
- Бэкап вручную: `bash deploy/backup.sh` (файлы в `backups/`, хранятся 14 последних)
- Восстановление: `gunzip -c backups/gp-<дата>.sql.gz | docker compose exec -T db psql -U gp -d gp`
- Демо-данные на сервере не загружаются. Посмотреть на них можно только локально: `npm run seed:demo`.
