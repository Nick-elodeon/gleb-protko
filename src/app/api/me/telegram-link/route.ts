import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { createLinkCode, unlinkTelegram } from "@/lib/notify/link";
import { botUsername, telegramConfigured } from "@/lib/notify/telegram";

/** POST — новый одноразовый код (10 мин) и ссылка t.me/<bot>?start=<code>. Без токена бота — 409 с понятным текстом. */
export const POST = route(async () => {
  const s = await requireSession("viewer");
  if (!telegramConfigured()) return json({ error: "Telegram не подключён: в настройках сервера нет TELEGRAM_BOT_TOKEN. Попросите администратора подключить бота.", configured: false }, 409);
  const { code, expiresAt } = await createLinkCode(s.userId);
  const bot = await botUsername();
  return json({ code, expiresAt, bot, url: bot ? `https://t.me/${bot}?start=${code}` : null });
});

/** DELETE — отвязать Telegram. */
export const DELETE = route(async () => {
  const s = await requireSession("viewer");
  await unlinkTelegram(s.userId);
  return json({ ok: true });
});
