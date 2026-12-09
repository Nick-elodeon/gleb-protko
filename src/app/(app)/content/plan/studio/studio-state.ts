import type { Biz } from "@/lib/content/d/pure";
import type { LangCode } from "@/components/content/language-picker";
import type { IdeaNetwork } from "@/lib/content/ie/taxonomy";

/** The studio's form kept in the tab (sessionStorage) for 24 hours, and the estimated stages of a running plan. */
export const DRAFT_TTL_MS = 24 * 3600 * 1000;
export const GOAL_MAX = 400;
export const audienceLimit = 2400;
export const IDEAS_MIN = 3, IDEAS_MAX = 16;
export type StudioDraft = { businesses: Biz[]; weeks: number; trial: boolean; goal: string; networks: IdeaNetwork[]; language: LangCode; /** SA «Аудитория» */ audience: string; /** SA «Идей» 3..16; null = every free slot of the window */ ideaCount: number | null; at: number };

export const draftFresh = (at: number, now: number) => at > 0 && now - at < DRAFT_TTL_MS;

/** A stored draft, or null when it is missing, broken or older than 24 hours. Never throws. */
export function parseDraft(raw: string | null, now: number): StudioDraft | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as Partial<StudioDraft>;
    if (!d || typeof d.at !== "number" || !draftFresh(d.at, now)) return null;
    const businesses = Array.isArray(d.businesses) ? d.businesses.filter((b): b is Biz => b === "polar" || b === "homestory") : [];
    const networks = Array.isArray(d.networks) ? d.networks.filter((n): n is IdeaNetwork => n === "instagram" || n === "facebook" || n === "threads") : [];
    const language: LangCode = d.language === "ru" || d.language === "en" ? d.language : "lv";
    const weeks = typeof d.weeks === "number" && d.weeks >= 1 && d.weeks <= 4 ? Math.floor(d.weeks) : 2;
    return { businesses, weeks, trial: d.trial !== false, goal: typeof d.goal === "string" ? d.goal.slice(0, GOAL_MAX) : "", networks: networks.includes("instagram") ? networks : ["instagram", ...networks], language, audience: typeof d.audience === "string" ? d.audience.slice(0, audienceLimit) : "", ideaCount: typeof d.ideaCount === "number" && d.ideaCount >= IDEAS_MIN && d.ideaCount <= IDEAS_MAX ? Math.floor(d.ideaCount) : null, at: d.at };
  } catch { return null; }
}

/** Stage times are estimates (the worker reports no percent): they only move forward. */
const SECOND = 25, LAST = 90;
export const stageIndex = (waited: number) => (waited >= LAST ? 2 : waited >= SECOND ? 1 : 0);
export function stagePercent(waited: number, done: boolean): number {
  if (done) return 100;
  return Math.min(95, stageIndex(waited) === 2 ? 80 + Math.min(15, Math.floor((waited - LAST) / 3)) : Math.round((waited / LAST) * 80) + 5);
}

/** What the home composer «Контент-план» hands over: `?build=1&biz=&lang=&goal=`. Validated like the old plan page did; nothing starts by itself. */
/** `language: null` = the link named none (or junk): the studio uses the business language, not a fixed LV (P1-15). */
export type StudioHandoff = { business: Biz; language: LangCode | null; goal: string };
export function parseHandoff(sp: { build?: string | string[]; biz?: string | string[]; lang?: string | string[]; goal?: string | string[] }, allowed: readonly Biz[]): StudioHandoff | null {
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const biz = one(sp.biz);
  if (one(sp.build) !== "1" || (biz !== "polar" && biz !== "homestory") || !allowed.includes(biz)) return null;
  const lang = one(sp.lang);
  return { business: biz, language: lang === "ru" || lang === "en" || lang === "lv" ? lang : null, goal: (one(sp.goal) ?? "").trim().slice(0, GOAL_MAX) };
}

/** The «Идей» stepper: «−» below 3 goes back to «все слоты», «+» from «все» starts at 8, the ends stay at 3 and 16. */
export function stepIdeas(value: number | null, dir: 1 | -1): number | null {
  if (value === null) return dir === 1 ? 8 : null;
  if (dir === -1) return value <= IDEAS_MIN ? null : value - 1;
  return Math.min(IDEAS_MAX, value + 1);
}
