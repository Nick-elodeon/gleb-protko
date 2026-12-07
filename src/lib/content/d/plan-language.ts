/**
 * One output language per plan run (Social Assist: `input.language` overrides the saved brand locales; every idea carries
 * `details.language`). The default of a brand is its first saved language, and `lv` for a brand without one (both brands: lv).
 */
export const PLAN_LANGUAGES = ["lv", "ru", "en"] as const;
export type PlanLanguage = (typeof PLAN_LANGUAGES)[number];

export function isPlanLanguage(x: unknown): x is PlanLanguage {
  return typeof x === "string" && (PLAN_LANGUAGES as readonly string[]).includes(x);
}

/** The language chosen for the run; without a choice the brand's default (first saved language), else `lv`. */
export function resolvePlanLanguage(chosen: unknown, brandDefaults?: readonly string[] | null): PlanLanguage {
  if (isPlanLanguage(chosen)) return chosen;
  const first = (brandDefaults ?? []).find(isPlanLanguage);
  return first ?? "lv";
}

/** Language of an idea (`details.language`); an idea without it is Russian when its title has Cyrillic, else Latvian. */
export function ideaLanguageOf(details: unknown, title = ""): PlanLanguage {
  const l = (details as { language?: unknown } | null | undefined)?.language;
  if (isPlanLanguage(l)) return l;
  return /[Ѐ-ӿ]/u.test(title) ? "ru" : "lv";
}
