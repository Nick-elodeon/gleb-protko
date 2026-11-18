/**
 * Режим «LV обязателен» (M3-14 = M1-12, `11` §6.4, Р-34, Q-L7). «Консервативный» (default until the VVC letter): an OFFER creative
 * (price, terms, discount, «бесплатно», a gift card…) in RU / EN needs an LV analogue of the offer (and an LV landing) — otherwise it
 * is blocked before approval; an image creative without LV gets a warning. «Стандартный»: an offer without LV is a warning, an image
 * RU / EN creative without prices is fine. Language of the text is the declared one (`lang`), never guessed from a name only.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { mutate, userActor, withTx } from "@/lib/mutate";

export type LanguageMode = "conservative" | "standard";
export const LANGUAGE_KEY = "marketing.language_mode";

const OFFER = /(?:\d+[.,]?\d*\s*(?:€|eur|евро|eiro)|€\s*\d|\bцен[аыу]\b|\bcena\b|\bprice\b|бесплатн|bezmaksas|\bfree\b|скидк|atlaid|discount|\d+\s*%|акци[яи]|подарочн|dāvanu kart|gift card|абонемент|abonement|subscription|первая сессия|pirmā sesija|first session|замер бесплатно)/iu;

export const isOfferText = (text: string, offer?: string | null) => (!!offer && offer !== "none") || OFFER.test(text);

export type LanguageCheck = { level: "ok" | "warn" | "block"; reason: string | null };

export function checkLanguage(i: { mode: LanguageMode; lang: "lv" | "ru" | "en"; text: string; offer?: string | null; hasLvVersion: boolean; lvLanding?: boolean }): LanguageCheck {
  if (i.lang === "lv") return { level: "ok", reason: null };
  const offer = isOfferText(i.text, i.offer);
  if (offer && (!i.hasLvVersion || i.lvLanding === false)) {
    const reason = !i.hasLvVersion ? "Офферный креатив без латышского аналога (цена, условия, скидка): нужен LV-вариант того же предложения." : "Нет LV-версии лендинга для оффера.";
    return { level: i.mode === "conservative" ? "block" : "warn", reason };
  }
  if (!i.hasLvVersion) return i.mode === "conservative" ? { level: "warn", reason: "Имиджевый креатив без LV-версии: в консервативном режиме лучше добавить LV-субтитры." } : { level: "ok", reason: null };
  return { level: "ok", reason: null };
}

export async function getLanguageMode(business: Business): Promise<LanguageMode> {
  const rows = (await db().execute(sql`select value from settings where key = ${LANGUAGE_KEY} and business is null limit 1`)) as unknown as { value: Partial<Record<Business, LanguageMode>> }[];
  return rows[0]?.value?.[business] === "standard" ? "standard" : "conservative";
}

/** Owner only, with a reason in the journal (risk of a VVC order: раздел 9.4 п.21). */
export async function setLanguageMode(s: Session, business: Business, mode: LanguageMode, reason: string): Promise<void> {
  if (s.role !== "owner") throw new UserError("Режим языка меняет только владелец.", 403);
  if (mode === "standard" && reason.trim().length < 3) throw new UserError("Напишите причину (например, ответ VVC).", 422);
  const cur = await getLanguageMode(business);
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${LANGUAGE_KEY}, null, ${JSON.stringify({ [business]: mode })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = settings.value || excluded.value, updated_at = now()`);
  await withTx((tx) => mutate(tx, { entityType: "marketing_language", entityId: business, actor: userActor(s.userId), changes: { mode: [cur, mode], reason: [null, reason.slice(0, 300)] } }));
}
