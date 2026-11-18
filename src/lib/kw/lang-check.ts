/** Language check (D.1 п.6): per business and language of the core — is there a campaign / group in that language and a landing page in it. */
import { and, eq, isNull, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { KwLang } from "../db/schema/kw";

export type LangCheckRow = { lang: KwLang; keywords: number; accountObjects: number; landingPages: number; landingOk: number; problems: string[] };
export const LANG_NAME: Record<KwLang, string> = { lv: "латышский", ru: "русский", en: "английский" };

/** Pure: the sentences of the check. Since September 2026 manual language criteria in Search are not supported: the language is held by texts, keywords and separate campaigns. */
export function langProblems(r: Pick<LangCheckRow, "lang" | "keywords" | "accountObjects" | "landingPages" | "landingOk">): string[] {
  const p: string[] = [];
  if (r.keywords === 0) return p;
  if (r.accountObjects === 0) p.push(`Нет кампании или группы на языке «${LANG_NAME[r.lang]}»: ключи этого языка не в аккаунте.`);
  if (r.landingPages === 0) p.push(`Нет посадочной страницы на языке «${LANG_NAME[r.lang]}»: добавьте адрес, пока реклама ведёт на чужой язык.`);
  else if (r.landingOk === 0) p.push(`Посадочная на языке «${LANG_NAME[r.lang]}» не отвечает или не проверялась.`);
  return p;
}

export async function languageCheck(business: Business): Promise<LangCheckRow[]> {
  const kws = await db().select({ lang: schema.kwKeywords.lang }).from(schema.kwKeywords).where(and(eq(schema.kwKeywords.business, business), inArray(schema.kwKeywords.status, ["idea", "active", "paused"])));
  const objs = await db().select({ lang: schema.adsObjects.lang }).from(schema.adsObjects).where(and(eq(schema.adsObjects.platform, "google"), eq(schema.adsObjects.business, business), inArray(schema.adsObjects.level, ["campaign", "ad_group"]), isNull(schema.adsObjects.removedAt)));
  const pages = await db().select().from(schema.landingPages).where(eq(schema.landingPages.business, business));
  return (["lv", "ru", "en"] as const).map((lang) => {
    const base = { lang, keywords: kws.filter((k) => k.lang === lang).length, accountObjects: objs.filter((o) => o.lang === lang).length, landingPages: pages.filter((p) => p.lang === lang).length, landingOk: pages.filter((p) => p.lang === lang && p.lastStatus !== null && p.lastStatus >= 200 && p.lastStatus < 400).length };
    return { ...base, problems: langProblems(base) };
  });
}

export async function addLandingPage(business: Business, lang: KwLang, url: string): Promise<{ ok: boolean; error?: string }> {
  let u: URL;
  try { u = new URL(url); } catch { return { ok: false, error: "Адрес должен начинаться с https://" }; }
  if (u.protocol !== "https:") return { ok: false, error: "Адрес должен начинаться с https://" };
  await db().insert(schema.landingPages).values({ business, lang, url: u.toString(), kind: "landing" }).onConflictDoNothing();
  return { ok: true };
}
export async function removeLandingPage(id: string, business: Business): Promise<boolean> {
  return (await db().delete(schema.landingPages).where(and(eq(schema.landingPages.id, id), eq(schema.landingPages.business, business))).returning({ id: schema.landingPages.id })).length > 0;
}
