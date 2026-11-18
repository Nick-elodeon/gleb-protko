/**
 * Validator of negative keywords (M3-12, critic P1-16 сценарий 2): search terms are written by anybody, so a classifier (or a
 * poisoned query) can propose a negative that kills the main demand. A negative is BLOCKED when every word of it is found in an
 * active keyword of the business or in a «горячий» / «бренд» cluster of the semantic core: «пошив штор» while «пошив штор рига» is
 * an active keyword → block. Words are compared by stem (RU/LV endings), case and diacritics ignored.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Business } from "@/lib/db/schema";

const DIACRITICS = /[̀-ͯ]/g;
export const normWord = (w: string) => w.toLowerCase().normalize("NFD").replace(DIACRITICS, "").replace(/ё/g, "е").replace(/[^\p{L}\p{N}]/gu, "");
export const words = (s: string) => s.split(/\s+/).map(normWord).filter((w) => w.length > 0);
/** Crude stem: drop up to 2 trailing letters on words of 5+ letters («штор» = «шторы» = «шторам»; «aizkari» = «aizkaru»). */
export const stem = (w: string) => (w.length >= 6 ? w.slice(0, w.length - 2) : w.length >= 5 ? w.slice(0, w.length - 1) : w);
const sameWord = (a: string, b: string) => { const x = stem(a), y = stem(b); return x === y || (x.length >= 4 && y.startsWith(x)) || (y.length >= 4 && x.startsWith(y)); };

/** Which of `keywords` this negative would cut (all words of the negative are inside the keyword). */
export function conflictsWith(negative: string, keywords: string[]): string[] {
  const n = words(negative);
  if (!n.length) return [];
  return keywords.filter((k) => { const kw = words(k); return n.every((w) => kw.some((x) => sameWord(w, x))); });
}

/** Active keywords of the business (cabinet keywords + the semantic core «hot» / «brand» when the core exists). */
export async function protectedKeywords(business: Business | null): Promise<string[]> {
  if (!business) return [];
  const out: string[] = [];
  const cab = (await db().execute(sql`select keyword_text as t from ads_objects where business = ${business} and level = 'keyword' and removed_at is null and keyword_text is not null and upper(coalesce(status,'')) in ('ACTIVE','ENABLED')`)) as unknown as { t: string }[];
  out.push(...cab.map((r) => r.t));
  // the semantic core (M2 lane) may not be deployed yet
  const core = (await db().execute(sql`select to_regclass('public.kw_keywords') is not null as ok`)) as unknown as { ok: boolean }[];
  if (core[0]?.ok) {
    const rows = (await db().execute(sql`select text as t from kw_keywords where business = ${business} and (status = 'active' or intent in ('hot','brand'))`)) as unknown as { t: string }[];
    out.push(...rows.map((r) => r.t));
  }
  return [...new Set(out)];
}

export async function negativeConflicts(business: Business | null, negative: string): Promise<string[]> {
  return conflictsWith(negative, await protectedKeywords(business));
}
