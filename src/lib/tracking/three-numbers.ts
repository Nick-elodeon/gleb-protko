/**
 * «Три числа рядом» (MARKETING-PLAN 1.4а, `08` §6.4): «платформа говорит» (grey, model) / «CRM подтверждает» (the truth for money) /
 * «не удалось привязать» (share: ≤ 20 % green, 20–40 % yellow, > 40 % red). Pure.
 * The assistant may not name a return / price when the cohort is immature or the unattributed share is above 40 %; moving budget between
 * channels is blocked already above 30 % (`10`).
 */
export type ShareLevel = "green" | "yellow" | "red" | "unknown";
export type ThreeNumbers = { platform: number | null; crm: number; unattributed: number; total: number; share: number | null; level: ShareLevel };

export const SHARE_GREEN = 0.2;
export const SHARE_RED = 0.4;
export const REALLOCATION_MAX = 0.3;
export const MIN_LEADS_FOR_SHARE = 5;

export function shareLevel(unattributed: number, total: number): ShareLevel {
  if (total < MIN_LEADS_FOR_SHARE) return "unknown";
  const s = unattributed / total;
  return s <= SHARE_GREEN ? "green" : s <= SHARE_RED ? "yellow" : "red";
}

export function threeNumbers(platform: number | null, crm: number, unattributed: number, total: number): ThreeNumbers {
  return { platform, crm, unattributed, total, share: total ? unattributed / total : null, level: shareLevel(unattributed, total) };
}

/** May the assistant (or a card) say «отдача / цена записи = X»? */
export function aiMayNameReturn(i: { unattributedShare: number | null; cohortMature: boolean }): { ok: boolean; why: string | null } {
  if (!i.cohortMature) return { ok: false, why: "когорта не созрела" };
  if (i.unattributedShare == null) return { ok: false, why: "нет заявок за период" };
  if (i.unattributedShare > SHARE_RED) return { ok: false, why: "больше 40 % заявок без привязки" };
  return { ok: true, why: null };
}

export const reallocationAllowed = (unattributedShare: number | null) => unattributedShare != null && unattributedShare <= REALLOCATION_MAX;

export const LEVEL_TEXT: Record<ShareLevel, string> = { green: "норма", yellow: "внимание", red: "сквозная аналитика слепа", unknown: "мало заявок для вывода" };

/** The ten typical reasons of the gap (`08` §6.4) for the «Расхождения» block. */
export const GAP_REASONS = [
  "Просмотры (view-through, 1d_view / engaged view) Meta засчитывает, CRM их не видит.",
  "Модельные конверсии платформы без согласия пользователя.",
  "Платформа считает до чистки спама, CRM — после дедупликации и спама.",
  "Посетитель отказался от cookie: касание не сохранено (consent_denied).",
  "Запись в Altegio без предыстории (нет заявки, звонка или сообщения перед ней).",
  "Звонки без номера под источник.",
  "Разные окна: у платформы 7 дней после клика, у CRM своё окно.",
  "Задержки: Meta дозревает до 28 дней, офлайн-импорт Google — с задержкой.",
  "Часовой пояс кабинета и валюта.",
  "Смена устройства или браузера (встроенный браузер Instagram).",
] as const;
