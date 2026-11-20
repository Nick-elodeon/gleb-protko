import { startOfWeek, subWeeks } from "date-fns";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { db, schema } from "./db";
import { env } from "./env";
import { periodMetrics, delta } from "./metrics";
import { summarizeWeek, aiReady } from "./ai";
import { getBrand } from "./posts";
import * as tgm from "./telegram";

export function lastWeekRange(now = new Date()) {
  const tz = env().TZ_BUSINESS;
  const local = toZonedTime(now, tz);
  const thisMonday = startOfWeek(local, { weekStartsOn: 1 });
  const lastMonday = subWeeks(thisMonday, 1);
  const prevMonday = subWeeks(thisMonday, 2);
  return {
    cur: { from: fromZonedTime(lastMonday, tz), to: fromZonedTime(thisMonday, tz) },
    prev: { from: fromZonedTime(prevMonday, tz), to: fromZonedTime(lastMonday, tz) },
  };
}

export function formatReportHeader(cur: Awaited<ReturnType<typeof periodMetrics>>, prev: Awaited<ReturnType<typeof periodMetrics>>) {
  const line = (label: string, a: number | null, b: number | null, unit = "") => {
    const d = delta(a, b);
    return `• ${label}: <b>${a ?? "—"}${unit}</b>${d !== null ? ` (${d > 0 ? "+" : ""}${d}%)` : ""}`;
  };
  return [
    `📊 <b>Неделя ${cur.from} — ${cur.to}</b>`,
    line("Записи", cur.bookings, prev.bookings),
    line("Первые визиты", cur.firstVisits, prev.firstVisits),
    line("Получено (платежи)", Math.round(cur.revenue), Math.round(prev.revenue), " €"),
    line("Реклама: расход", Math.round(cur.adSpend), Math.round(prev.adSpend), " €"),
    line("Заявки с рекламы (CRM)", cur.adLeads, prev.adLeads),
    line("Цена заявки (от 5 заявок)", cur.cpl, prev.cpl, " €"),
    line("Просмотры IG", cur.views, prev.views),
    line("Сохранения", cur.saves, prev.saves),
  ].join("\n");
}

export async function weeklyReport(opts: { send?: boolean } = {}) {
  const { cur, prev } = lastWeekRange();
  const [mc, mp] = await Promise.all([periodMetrics(cur.from, cur.to), periodMetrics(prev.from, prev.to)]);
  const brand = await getBrand();
  let summary = "";
  if (await aiReady()) {
    summary = await summarizeWeek({ thisWeek: mc, lastWeek: mp }, brand.name).catch((e) => `AI-разбор недоступен: ${(e as Error).message}`);
  }
  const text = `${formatReportHeader(mc, mp)}\n\n${tgm.escapeHtml(summary)}`.trim();
  await db().insert(schema.reports).values({ periodStart: mc.from, periodEnd: mc.to, metrics: { cur: mc, prev: mp }, summary: text });
  if (opts.send !== false && env().TELEGRAM_BOT_TOKEN) {
    for (const chat of env().TELEGRAM_ALLOWED_CHAT_IDS.split(",").map((s) => s.trim()).filter(Boolean)) {
      await tgm.sendText(chat, text.slice(0, 4000), [[{ text: "🖥 Дашборд", url: `${env().APP_URL}/` }]]).catch((e) => console.error(e));
    }
  }
  return text;
}
