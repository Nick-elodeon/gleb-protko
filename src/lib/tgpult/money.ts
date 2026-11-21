/**
 * Деньги в Telegram (D11, S13, 03-spec §1/§8): что можно решить прямо в чате, что — только в панели.
 * Чистая логика без базы и сети (тест `tg-money-limit`).
 *
 *   plain — обычная карточка: [Да] [Нет] [Комментарий] (без денег и без текста клиенту);
 *   money — деньги в пределах лимита (по умолчанию 300 €): «Да» требует PIN, если с последнего ввода прошло больше 7 дней;
 *   panel — только «Открыть в панели»: текст клиенту, высокий риск, ручной шаг, расход рекламы, сумма выше лимита или сумма не указана.
 *
 * Сумму и вид берём из полей кода (`amountCents`, `kind`), а не из текста карточки (S8).
 */
import { telegramOpenOnly } from "../auth/danger";
import type { ApprovalView } from "./ports";

/** Лимит по умолчанию, € в центах; настраивается `telegram.money_limit_cents`. */
export const DEFAULT_MONEY_LIMIT_CENTS = 30_000;

/** Текст клиенту: решается только в панели (владелец его читает целиком). */
const CLIENT_TEXT = /^(?:campaign|message|outbox|reminder|debt|booking\.message|client)/i;
/** Деньги по названию вида: КП, скидка, счёт, возврат, оплата. */
const MONEY_KIND = /^(?:quote|invoice|discount|refund|payment)/i;

export type PanelReason = "client_text" | "risk" | "manual" | "kind" | "ads_spend" | "over_limit" | "no_amount";
export type ChatRoute = { mode: "plain" } | { mode: "money"; amountCents: number } | { mode: "panel"; reason: PanelReason };

type RouteInput = Pick<ApprovalView, "kind" | "amountCents" | "telegramButtons" | "risk">;

/** Решение про деньги: есть сумма, вид «КП/скидка/счёт/возврат/оплата» или реклама, которая возвращает расход. */
export const isMoneyApproval = (a: Pick<ApprovalView, "kind" | "amountCents">): boolean =>
  a.amountCents != null || MONEY_KIND.test(a.kind) || telegramOpenOnly(a.kind);

export function chatRoute(a: RouteInput, limitCents: number = DEFAULT_MONEY_LIMIT_CENTS, opts: { manual?: boolean } = {}): ChatRoute {
  if (CLIENT_TEXT.test(a.kind)) return { mode: "panel", reason: "client_text" };
  if (a.risk === "high") return { mode: "panel", reason: "risk" };
  if (opts.manual) return { mode: "panel", reason: "manual" };
  // Реклама, которая поднимает или возвращает расход (бюджет, ставка, возобновление): сервис решений не примет «Да» из Telegram
  // (`telegramOpenOnly`, danger.ts), поэтому PIN тут не предлагаем — только «Открыть в панели», при любой сумме.
  if (telegramOpenOnly(a.kind)) return { mode: "panel", reason: "ads_spend" };
  if (isMoneyApproval(a)) {
    if (a.amountCents == null) return { mode: "panel", reason: "no_amount" };
    if (a.amountCents > limitCents) return { mode: "panel", reason: "over_limit" };
    return { mode: "money", amountCents: a.amountCents };
  }
  // Вид без денег и без текста клиенту: решает флаг вида (2B `telegramButtons`); без флага — можно.
  if (a.telegramButtons === false) return { mode: "panel", reason: "kind" };
  return { mode: "plain" };
}

/** Что показать вместо кнопок «Да»: нет PIN или это не деньги в лимите. */
export const needsPin = (r: ChatRoute): r is Extract<ChatRoute, { mode: "money" }> => r.mode === "money";

/** Сумма для текста бота: «120 €» (целые евро, с центами только если они есть). */
export function eur(cents: number): string {
  const v = cents / 100;
  return `${Number.isInteger(v) ? v : v.toFixed(2).replace(".", ",")} €`;
}
