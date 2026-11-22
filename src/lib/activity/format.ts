/**
 * History formatting (1B.6): audit `changes` → «Сумма: 920 € → 880 €». Labels come from `entities.fields`,
 * money/dates follow SPEC §8.3 («925 €», «чт 19 ноя, 15:00»). Pure functions — unit tested without a DB.
 */
import { fmtMoney, toCents } from "../money";
import { TZ } from "../time";
import type { FieldMeta } from "../entities";
import { ORDER_STAGE_LABEL, PIPELINES, CHANNEL_LABEL } from "../crm/constants";
import type { FieldChange } from "./types";
import { PURPOSE_LABEL } from "../consent/purposes";
import type { ConsentPurpose } from "../db/schema/consent";
import { chipByKey } from "../marketing/attribution-normalize";
import { t } from "@/i18n";

const STATUS_LABEL: Record<string, string> = {
  ...ORDER_STAGE_LABEL,
  todo: "К выполнению", in_progress: "В работе", waiting: "Ждёт", done: "Готово", cancelled: "Отменено",
  open: "Открыта", won: "Выиграна", lost: "Проиграна", closed: "Закрыт", snoozed: "Отложен",
  booked: "Записан", confirmed: "Подтверждена", attended: "Пришёл", no_show: "Не пришёл", canceled: "Отменена",
  active: "Активен", expired: "Истёк", used: "Использован", frozen: "Заморожен",
  low: "Низкий", normal: "Обычный", high: "Высокий", urgent: "Срочно",
  homestory: "HomeStory", polar: "Polar",
  draft: "Черновик", sent: "Отправлено", accepted: "Принято", declined: "Отклонено",
  // 4B feedback statuses, 4C consent states.
  new: "Новый", granted: "Дано", withdrawn: "Отозвано", confirmed_by_staff: "подтверждено вручную",
};
for (const p of PIPELINES) for (const s of p.stages) STATUS_LABEL[s.key] ??= s.label;

const EMPTY = "—";
const MONTHS = ["янв", "фев", "мар", "апр", "мая", "июн", "июл", "авг", "сен", "окт", "ноя", "дек"];
const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/** «чт 19 ноя, 15:00»; a date without time (or midnight in Riga) → «чт 19 ноя». */
export function fmtWhen(v: string | Date): string {
  const d = new Date(v);
  if (isNaN(d.getTime())) return String(v);
  const parts = new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const o: Record<string, string> = {};
  for (const p of parts) o[p.type] = p.value.replace(/\.$/, "");
  const date = `${o.weekday} ${o.day} ${MONTHS[Number(o.month) - 1]}`;
  const dateOnly = typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  return dateOnly || (o.hour === "00" && o.minute === "00") ? date : `${date}, ${o.hour}:${o.minute}`;
}

/** Money value as stored: numeric string «920.00», a number of euros, or `…Cents` integers. */
export function fmtMoneyValue(v: unknown, field = ""): string {
  if (v === null || v === undefined || v === "") return EMPTY;
  try {
    const cents = /cents$/i.test(field) ? Math.round(Number(v)) : toCents(v as string | number);
    return Number.isFinite(cents) ? fmtMoney(cents) : String(v);
  } catch {
    return String(v);
  }
}

/** One value in the history. `users` resolves user ids (kind `user`). */
const FEEDBACK_SOURCE: Record<string, string> = { visit: "После визита", order: "После заказа", manual: "Внесён вручную" };

export function fmtValue(v: unknown, meta: FieldMeta | undefined, field: string, users: Map<string, string> = new Map(), type = ""): string {
  if (type === "order" && typeof v === "string" && (field === "stage" || field === "status") && ORDER_STAGE_LABEL[v as keyof typeof ORDER_STAGE_LABEL]) return ORDER_STAGE_LABEL[v as keyof typeof ORDER_STAGE_LABEL];
  if (v === null || v === undefined || v === "") return EMPTY;
  if (type === "feedback" && field === "rating") return `${v} из 5`;
  if (type === "feedback" && field === "source") return FEEDBACK_SOURCE[String(v)] ?? String(v);
  // «Откуда узнали?» (how_found): ключ ответа → его подпись («facebook» → «Facebook / Instagram»).
  if (field === "how_found" && typeof v === "string") return chipByKey(v)?.label ?? v;
  const kind = meta?.kind ?? (/cents$/i.test(field) ? "money" : /(At|Until)$/.test(field) ? "date" : undefined);
  if (kind === "money") return fmtMoneyValue(v, field);
  if (kind === "date") return typeof v === "string" || v instanceof Date ? fmtWhen(v) : String(v);
  if (kind === "user") return typeof v === "string" ? users.get(v) ?? "сотрудник" : String(v);
  if (typeof v === "boolean") return v ? "да" : "нет";
  if (Array.isArray(v)) {
    if (!v.length) return EMPTY;
    if (v.every((x) => typeof x === "string" || typeof x === "number")) return v.map((x) => STATUS_LABEL[String(x)] ?? String(x)).join(", ");
    return `${v.length} ${plural(v.length, "элемент", "элемента", "элементов")}`;
  }
  if (typeof v === "object") return "изменено";
  if (typeof v === "string") {
    if (kind === "status" || STATUS_LABEL[v]) return STATUS_LABEL[v] ?? v;
    if (CHANNEL_LABEL[v] && field === "channel") return CHANNEL_LABEL[v];
    if (ISO.test(v) && v.length > 10) return fmtWhen(v);
    return v.length > 120 ? `${v.slice(0, 119)}…` : v;
  }
  return String(v);
}

/** Human label of a field: registry label, else a readable fallback (never a raw camelCase key when avoidable). */
export function fieldLabel(field: string, fields: Record<string, FieldMeta> | undefined): string {
  const l = fields?.[field]?.label;
  if (l) return l;
  // Consent journal (4C): audit field `consent.<purpose>` → «Согласие: Рассылки: WhatsApp».
  if (field.startsWith("consent.")) return `Согласие: ${PURPOSE_LABEL[field.slice(8) as ConsentPurpose] ?? field.slice(8)}`;
  const FALLBACK: Record<string, string> = {
    assetId: "Файл", tag: "Тег", label: "Подпись", clientVisible: "Видно клиенту", deletedAt: "Удалено", body: "Текст",
    contactId: "Клиент", dealId: "Сделка", orderId: "Заказ", parentId: "Родительская задача", kind: "Тип", notes: "Заметки",
    checklist: "Чек-лист", needsReview: "Нужна проверка", reviewState: "Проверка", completedAt: "Выполнено", items: "Позиции",
    rating: "Оценка", source: "Источник", publicOk: "Можно публиковать", tags: "Теги", healthOverride: "Допуск по анкете", decision: "Решение по анкете", result: "Результат анкеты", version: "Версия текста",
  };
  if (field === "how_found") return t("common.activity.howFound");
  // Неизвестный служебный ключ (how_found, snake_case, camelCase) не показываем как есть.
  return FALLBACK[field] ?? (/^[a-z]+([A-Z_][a-zA-Z]*)+$/.test(field) ? t("common.activity.someField") : field);
}

export function formatChanges(changes: Record<string, [unknown, unknown]>, fields: Record<string, FieldMeta> | undefined, users: Map<string, string> = new Map(), type = ""): FieldChange[] {
  return Object.entries(changes ?? {}).map(([field, pair]) => {
    const [from, to] = Array.isArray(pair) ? pair : [null, pair];
    const meta = fields?.[field];
    return { field, label: fieldLabel(field, fields), from: fmtValue(from, meta, field, users, type), to: fmtValue(to, meta, field, users, type) };
  });
}

export function plural(n: number, one: string, few: string, many: string) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  if (b === 1) return one;
  return many;
}

const VERB: Record<string, string> = {
  create: "создал(а)", delete: "удалил(а)", status: "сменил(а) статус", export: "выгрузил(а)", undo: "отменил(а) изменение",
  link_created: "создал(а) ссылку", ai_apply: "применил(а) предложение ИИ", read_c3: "открыл(а) особые данные",
};

const ACC: Record<string, string> = { Задача: "задачу", Сделка: "сделку", Рассылка: "рассылку", Запись: "запись" };
const acc = (label: string) => ACC[label] ?? label.toLowerCase();

/**
 * Безличная фраза для изменений без человека (система, интеграция, клиент по ссылке): «Изменено «Сумма»: …»,
 * «Согласие на рассылки WhatsApp: дано» — без «Система изменил(а)».
 */
export function impersonalSummary(action: string, typeLabel: string, changes: FieldChange[]): string {
  if (action === "create") return t("common.activity.created", { what: typeLabel.toLowerCase() });
  if (action === "delete") return t("common.activity.deleted", { what: typeLabel.toLowerCase() });
  if (changes.length === 1 && changes[0].field.startsWith("consent.")) {
    const what = changes[0].label.replace(/^[^:]+: /, "");
    return changes[0].to === STATUS_LABEL.withdrawn ? t("common.activity.consentWithdrawn", { what }) : t("common.activity.consentGranted", { what });
  }
  if (changes.length === 1) return t("common.activity.changedOne", { field: changes[0].label });
  if (!changes.length) return t("common.activity.changedNone");
  return t("common.activity.changedMany", { n: changes.length });
}

/** «создал(а) задачу», «изменил(а) «Сумма»», «изменил(а) 3 поля». */
export function changeSummary(action: string, typeLabel: string, changes: FieldChange[]): string {
  if (action === "create") return `${VERB.create} ${acc(typeLabel)}`;
  if (action === "delete") return `${VERB.delete} ${acc(typeLabel)}`;
  if (VERB[action] && action !== "status") return VERB[action];
  // «отозвал(а) согласие: Рассылки: WhatsApp» instead of «изменил(а) «Согласие: …»».
  if (changes.length === 1 && changes[0].field.startsWith("consent.")) {
    const what = changes[0].label.replace(/^Согласие: /, "");
    return changes[0].to === "Отозвано" ? `отозвал(а) согласие: ${what}` : `записал(а) согласие: ${what}`;
  }
  if (changes.length === 1 && changes[0].field === "healthOverride") return "подтвердил(а) допуск по анкете";
  if (changes.length === 1) return `изменил(а) «${changes[0].label}»`;
  if (!changes.length) return "изменил(а)";
  return `изменил(а) ${changes.length} ${plural(changes.length, "поле", "поля", "полей")}`;
}
