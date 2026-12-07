import type { Biz } from "@/lib/content/d/pure";
import type { LangCode } from "@/components/content/language-picker";
import type { IdeaNetwork } from "@/lib/content/ie/taxonomy";

/** The studio's form kept in the tab (sessionStorage) for 24 hours, and the estimated stages of a running plan. */
export const DRAFT_TTL_MS = 24 * 3600 * 1000;
export const GOAL_MAX = 400;
export type StudioDraft = { businesses: Biz[]; weeks: number; trial: boolean; goal: string; networks: IdeaNetwork[]; language: LangCode; at: number };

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
    return { businesses, weeks, trial: d.trial !== false, goal: typeof d.goal === "string" ? d.goal.slice(0, GOAL_MAX) : "", networks: networks.includes("instagram") ? networks : ["instagram", ...networks], language, at: d.at };
  } catch { return null; }
}

/** Stage times are estimates (the worker reports no percent): they only move forward. */
const SECOND = 25, LAST = 90;
export const stageIndex = (waited: number) => (waited >= LAST ? 2 : waited >= SECOND ? 1 : 0);
export function stagePercent(waited: number, done: boolean): number {
  if (done) return 100;
  return Math.min(95, stageIndex(waited) === 2 ? 80 + Math.min(15, Math.floor((waited - LAST) / 3)) : Math.round((waited / LAST) * 80) + 5);
}
