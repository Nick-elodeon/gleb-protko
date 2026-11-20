/**
 * Что можно показать в Telegram (S7, 03-spec §8): в сообщениях Polar нет имени и текста клиента, только тема и ссылка
 * («Вопрос клиента Polar ждёт в панели»). Текст клиентов HomeStory ≤120 знаков, без ссылок. Правило списка: для Polar (и общих
 * карточек без бизнеса) заголовок показываем только у видов, где клиента нет (пост, план, реклама, правило, закрытие месяца);
 * всё остальное — общая строка по теме. Список белый: новый вид по умолчанию скрыт.
 */
import type { Business } from "../db/schema";
import type { Locale } from "../locale";
import { tr } from "./strings";

/** Виды карточек без данных клиента: их заголовок безопасен для Telegram и у Polar. */
const NO_CLIENT_KIND = /^(?:post\.|content\.|ads\.|mkt\.|lab\.|rule\.|month\.close|brief|ai\.|expense\.|plan\.)/;
/** Виды, про которых известно, что это клиент или его текст (общая строка «Вопрос клиента»). */
const CLIENT_KIND = /^(?:message|reply|quote|campaign|outbox|invoice|client|reminder|debt|discount|refund|payment|booking|crm|deal|order|lead|data\.)/;

export const MAX_CLIENT_TEXT = 120;

export function clip(text: string | null | undefined, max: number): string {
  const t = (text ?? "").replace(/https?:\/\/\S+/gi, "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Нужно ли прятать клиента в сообщении об этой карточке. */
export const hidesClient = (business: Business | "all" | null | undefined, kind: string): boolean =>
  business !== "homestory" && !NO_CLIENT_KIND.test(kind);

/** Заголовок и пояснение для Telegram. `title` и `summary` — как в панели; у Polar клиента в них нет. */
export function safeTexts(a: { business: Business | "all" | null | undefined; kind: string; title: string; summary?: string | null }, locale: Locale = "ru"): { title: string; summary: string | null; hidden: boolean } {
  if (hidesClient(a.business, a.kind)) {
    const polar = a.business === "polar";
    const client = CLIENT_KIND.test(a.kind);
    return { title: tr(locale, polar ? (client ? "card.polar.client" : "card.polar.other") : client ? "card.client" : "card.other"), summary: null, hidden: true };
  }
  // HomeStory и безопасные виды: текст клиента, если он попал в заголовок, обрезаем
  return { title: clip(a.title, a.business === "homestory" ? MAX_CLIENT_TEXT : 160), summary: a.summary ? clip(a.summary, a.business === "homestory" ? MAX_CLIENT_TEXT : 200) : null, hidden: false };
}
