/**
 * P1-15: the language a plan / a post is written in. Never a silent LV: the idea's own language, else the last language the person picked
 * for that business, else the brand's first language. Pure, so the board, the plan studio and tests share one rule.
 */
export type PlanLang = "lv" | "ru" | "en";
export const isPlanLang = (v: unknown): v is PlanLang => v === "lv" || v === "ru" || v === "en";

/** The brand's first language («defaultLanguages[0]»), lv when the brand names none we write in. */
export const brandFirstLang = (langs: readonly string[] | null | undefined): PlanLang => { const f = langs?.[0]; return isPlanLang(f) ? f : "lv"; };

/** localStorage key of the last language picked for a business (or a set of businesses, sorted). */
export const lastLangKey = (businesses: readonly string[]) => `gp-wp4-lang:${[...businesses].sort().join("+") || "all"}`;

/**
 * The default for a set of businesses: the remembered pick → the brand language they share → the first business's brand language → lv.
 * `remembered` is what localStorage holds (any string; junk is ignored).
 */
export function defaultLangFor(businesses: readonly string[], brandLang: Readonly<Record<string, PlanLang>>, remembered?: string | null): PlanLang {
  if (isPlanLang(remembered)) return remembered;
  const langs = [...new Set(businesses.map((b) => brandLang[b]).filter(isPlanLang))];
  if (langs.length >= 1) return langs[0];
  return "lv";
}

/** The language of a post made from one idea: the idea's own, else the business default (remembered pick or brand). */
export const ideaLang = (idea: { language?: string | null; business: string | null }, brandLang: Readonly<Record<string, PlanLang>>, remembered?: string | null): PlanLang =>
  isPlanLang(idea.language) ? idea.language : defaultLangFor(idea.business ? [idea.business] : [], brandLang, remembered);

/** Reads the remembered pick (browser only; blocked storage → none). */
export function readLastLang(businesses: readonly string[]): string | null {
  try { return window.localStorage.getItem(lastLangKey(businesses)); } catch { return null; }
}
export function saveLastLang(businesses: readonly string[], lang: PlanLang): void {
  try { window.localStorage.setItem(lastLangKey(businesses), lang); } catch { /* storage blocked: the brand language next time */ }
}
