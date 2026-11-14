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
