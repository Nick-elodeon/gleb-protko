/**
 * Campaign name convention (MARKETING-PLAN B.3, 08 §2.1): `{biz}_{plat}_{goal}_{geo}_{lang}_{offer}_{yymm}`, lower case Latin, e.g.
 * `prc_meta_book_pinki_ru_firstsession_2611`. The name is a hint (language and goal filters), never the key: objects are keyed by id.
 * A non-standard name does not break accounting: `namingOk = false` and the object lands in «кампании с нестандартным именем».
 */
export type ParsedName = { namingOk: boolean; biz: string | null; plat: string | null; goal: string | null; geo: string | null; lang: "lv" | "ru" | "en" | null; offer: string | null; yymm: string | null };

const LANGS = new Set(["lv", "ru", "en"]);
const PLATS = new Set(["meta", "goog", "google", "fb", "ig"]);

export function parseCampaignName(name: string | null | undefined): ParsedName {
  const empty: ParsedName = { namingOk: false, biz: null, plat: null, goal: null, geo: null, lang: null, offer: null, yymm: null };
  const parts = (name ?? "").trim().toLowerCase().split("_");
  if (parts.length < 7) return { ...empty, ...(guessLang(name)) };
  const [biz, plat, goal, geo, lang, ...rest] = parts;
  const yymm = rest[rest.length - 1];
  const offer = rest.slice(0, -1).join("_");
  const ok = /^[a-z0-9]+$/.test(biz) && PLATS.has(plat) && LANGS.has(lang) && /^\d{4}$/.test(yymm) && offer.length > 0;
  if (!ok) return { ...empty, ...(guessLang(name)) };
  return { namingOk: true, biz, plat, goal, geo, lang: lang as ParsedName["lang"], offer, yymm };
}

/** A non-standard name may still say its language as a separate token (`..._ru_...`). */
function guessLang(name: string | null | undefined): { lang: ParsedName["lang"] } {
  const t = (name ?? "").toLowerCase().split(/[^a-z]+/);
  const l = t.find((x) => LANGS.has(x));
  return { lang: (l as ParsedName["lang"]) ?? null };
}
