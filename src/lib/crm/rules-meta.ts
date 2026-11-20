import type { RuleKey } from "../settings-defaults";

/** Description of the five auto-task rules for the settings screen (client-safe, no database). */
export const RULE_META: Record<RuleKey, {
  label: string;
  /** What triggers the task. */
  when: string;
  /** Direction of the offset: after the event or before the event. */
  dir: "after" | "before";
  /** `title`: text is the task title; `draft`: text is a ready message for the client («К отправке»). */
  text: "title" | "draft";
  vars: string;
}> = {
  new_lead: { label: "Новая заявка", when: "первое сообщение нового клиента в инбоксе", dir: "after", text: "title", vars: "—" },
  measure_reminder: { label: "Напоминание о замере", when: "заказ переведён на этап «Замер» и указано время замера", dir: "before", text: "title", vars: "{имя}, {дата}" },
  quote_followup: { label: "КП отправлено: уточнить", when: "КП отправлено клиенту", dir: "after", text: "draft", vars: "{имя}, {номер}" },
  no_show: { label: "Неявка: написать клиенту", when: "запись Polar отмечена как «не пришёл»", dir: "after", text: "draft", vars: "{имя}, {дата}" },
  debt: { label: "Долг: напомнить об оплате", when: "заказ передан на доставку и по нему есть остаток", dir: "after", text: "draft", vars: "{имя}, {номер}, {сумма}" },
};

export const RULE_ORDER: RuleKey[] = ["new_lead", "measure_reminder", "quote_followup", "no_show", "debt"];

/** Offset in minutes (negative = before) shown as a human value: «+3 дн», «−24 ч», «+15 мин». */
export function offsetLabel(min: number): string {
  const sign = min < 0 ? "−" : "+";
  const a = Math.abs(min);
  if (a % 1440 === 0) return `${sign}${a / 1440} дн`;
  if (a % 60 === 0) return `${sign}${a / 60} ч`;
  return `${sign}${a} мин`;
}

export type OffsetUnit = "min" | "hour" | "day";
const UNIT_MIN: Record<OffsetUnit, number> = { min: 1, hour: 60, day: 1440 };
export const OFFSET_UNIT_LABEL: Record<OffsetUnit, string> = { min: "минут", hour: "часов", day: "дней" };

/** Russian plural: 1 минута, 2 минуты, 5 минут. */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100, b = a % 10;
  return a > 10 && a < 20 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}
const WORD: Record<OffsetUnit, [string, string, string]> = { min: ["минута", "минуты", "минут"], hour: ["час", "часа", "часов"], day: ["день", "дня", "дней"] };

/** The largest unit that holds the offset without a fraction: 15 min → 15 минут, 90 min → 90 минут, 120 → 2 часа, 2880 → 2 дня. */
export function splitOffset(min: number): { n: number; unit: OffsetUnit } {
  const a = Math.abs(Math.round(min));
  if (a > 0 && a % 1440 === 0) return { n: a / 1440, unit: "day" };
  if (a > 0 && a % 60 === 0) return { n: a / 60, unit: "hour" };
  return { n: a, unit: "min" };
}
/** Back to minutes with the sign of the rule (before the event is negative). */
export function joinOffset(n: number, unit: OffsetUnit, dir: "after" | "before"): number {
  const v = Math.round(Math.max(0, Number.isFinite(n) ? n : 0) * UNIT_MIN[unit]);
  return dir === "before" ? -v : v;
}
/** «15 минут», «1 час», «3 дня» (never «0.25 часа»). */
export function durationWords(min: number): string {
  const { n, unit } = splitOffset(min);
  const w = WORD[unit];
  return `${n} ${plural(n, w[0], w[1], w[2])}`;
}
/** «сразу», «через 15 минут», «за 24 часа до»: the term of a rule in words. */
export function offsetWords(min: number): string {
  if (min === 0) return "сразу";
  return min < 0 ? `за ${durationWords(min)} до` : `через ${durationWords(min)}`;
}
