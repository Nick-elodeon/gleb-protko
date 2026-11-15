/**
 * Тексты процесса на LV/RU/EN с предпросмотром на реальном клиенте (SPEC §3.16). Подставляет переменные из карточки клиента
 * и его ближайшей записи/заказа; чего не хватает — остаётся `{переменной}` и попадает в `missing` (клиенту такое не уйдёт).
 */
import { and, asc, desc, eq, gte } from "drizzle-orm";
import { db, schema } from "../db";
import { getSetting } from "../settings";
import { localizedRuleText } from "../crm/rule-texts";
import type { RuleKey } from "../settings-defaults";
import { fillTemplate } from "../crm/constants";
import { fmtMoney, toCents } from "../money";
import { fmt } from "../format";
import { catalogByKey } from "./catalog";
import { passLeftText } from "../today/batch";

export type Lang = "ru" | "lv" | "en";
export type ProcessTexts = { ru: string | null; lv: string | null; en: string | null; /** Откуда взяты тексты и можно ли править. */ editable: "rule" | "automation" | null };

const PASS: Record<Lang, string> = {
  ru: "{имя}, ваш абонемент «{название}» скоро закончится ({остаток}). Хотите продлить? Напишите, подберём время.",
  lv: "{имя}, jūsu abonements «{название}» drīz beigsies ({остаток}). Vēlaties pagarināt? Uzrakstiet, piemeklēsim laiku.",
  en: "Hi {имя}, your pass “{название}” is about to run out ({остаток}). Would you like to renew it? Write to us and we'll find a time.",
};

export async function textsOf(key: string): Promise<ProcessTexts> {
  const m = catalogByKey(key);
  if (key === "polar.pass_expiring") return { ru: PASS.ru, lv: PASS.lv, en: PASS.en, editable: null };
  if (m?.texts?.source === "rule") {
    const cfg = (await getSetting("rules"))[m.texts.key as RuleKey];
    if (!cfg) return { ru: null, lv: null, en: null, editable: null };
    const pick = (l: Lang) => { const t = localizedRuleText(m.texts!.key as RuleKey, cfg.text, l); return l === "ru" || t !== cfg.text ? t : null; };
    return { ru: cfg.text, lv: pick("lv"), en: pick("en"), editable: "rule" };
  }
  if (m?.texts?.source === "automation") {
    const [a] = await db().select().from(schema.automations).where(eq(schema.automations.key, m.texts.key));
    return { ru: a?.text ?? null, lv: null, en: null, editable: "automation" };
  }
  return { ru: null, lv: null, en: null, editable: null };
}

export type Preview = { text: string; lang: Lang; missing: string[]; fallbackToRu: boolean; client: { id: string; name: string; language: Lang } };

/** Отрисовать текст процесса на клиенте. `lang` по умолчанию — язык клиента. */
export async function previewOn(key: string, contactId: string, lang?: Lang): Promise<Preview> {
  const [c] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, contactId));
  if (!c) throw new Error("Клиент не найден");
  const want = (lang ?? c.language) as Lang;
  const texts = await textsOf(key);
  const raw = texts[want] ?? texts.ru ?? "";
  const fallbackToRu = !texts[want] && want !== "ru";
  const [bk] = await db().select().from(schema.bookings).where(and(eq(schema.bookings.contactId, c.id), gte(schema.bookings.startsAt, new Date()))).orderBy(asc(schema.bookings.startsAt)).limit(1);
  const [ord] = await db().select().from(schema.orders).where(eq(schema.orders.contactId, c.id)).orderBy(desc(schema.orders.createdAt)).limit(1);
  const [brand] = await db().select({ url: schema.brand.bookingUrl, address: schema.brand.address }).from(schema.brand).limit(1);
  const [pass] = await db().select().from(schema.passes).where(eq(schema.passes.contactId, c.id)).orderBy(desc(schema.passes.createdAt)).limit(1);
  const vars: Record<string, string | number | undefined> = {
    имя: c.name.split(" ")[0] || c.name, дата: bk ? fmt(bk.startsAt, "d MMMM, HH:mm") : ord?.measureAt ? fmt(ord.measureAt, "d MMMM, HH:mm") : undefined,
    номер: ord?.number, сумма: ord ? fmtMoney(Math.max(0, toCents(ord.total) - toCents(ord.paid))) : undefined, ссылка: brand?.url || undefined, адрес: brand?.address || undefined,
  };
  let text = fillTemplate(raw, vars);
  if (pass) text = text.replace("{название}", pass.title).replace("{остаток}", passLeftText({ remaining: pass.sessionsTotal, validUntil: pass.validUntil, daysLeft: null }, want));
  const missing = [...new Set([...text.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]))];
  return { text, lang: want, missing, fallbackToRu, client: { id: c.id, name: c.name, language: c.language as Lang } };
}

/** Сохранить русский текст процесса там, где он живёт сейчас (settings.rules или automations). Переводы LV/EN появятся вместе с таблицей 2A. */
export async function saveTextRu(key: string, text: string): Promise<void> {
  const m = catalogByKey(key);
  const clean = text.trim();
  if (!clean || clean.length > 2000) throw new Error("Текст: от 1 до 2000 символов");
  if (m?.texts?.source === "rule") {
    const { setSetting } = await import("../settings");
    const cur = await getSetting("rules");
    await setSetting("rules", { ...cur, [m.texts.key]: { ...cur[m.texts.key as RuleKey], text: clean } });
  } else if (m?.texts?.source === "automation") {
    await db().update(schema.automations).set({ text: clean }).where(eq(schema.automations.key, m.texts.key));
  } else throw new Error("У этого процесса нет редактируемого текста");
}
