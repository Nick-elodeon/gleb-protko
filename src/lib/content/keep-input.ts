/**
 * WP-3 (audit 09.12, invariants 1, 2, 5): what the person typed or picked is never overwritten by a button, a preset or an idea.
 * Pure helpers shared by the studio (brief, picked materials, brand) and «Знания» (tone presets); no DOM, no network.
 */
export type Biz = "polar" | "homestory";

/** sessionStorage: the picked materials of ONE business in this tab (never another brand's, never after the tab is closed). */
export const pickKey = (business: Biz) => `gp.studio.picked:${business}`;
/** sessionStorage: the studio brief of this tab until a post is made from it. */
export const BRIEF_KEY = "gp.studio.brief";
/** localStorage: the business the person last worked with in the studio (used when the header says «Все»). */
export const BIZ_KEY = "gp.studio.biz";

export type IdeaMerge = { brief: string; mode: "filled" | "replaced-auto" | "appended" | "same" };

/**
 * A click on an idea. Empty brief → the idea's text. A brief that is still exactly the text an idea put there (nobody edited it) →
 * the new idea's text (it was never the person's). The person's own text → kept, the idea added below it as a new paragraph.
 */
export function briefWithIdea(current: string, ideaText: string, autoText: string | null): IdeaMerge {
  const idea = ideaText.trim();
  if (!current.trim()) return { brief: idea, mode: "filled" };
  if (autoText !== null && current === autoText) return { brief: idea, mode: "replaced-auto" };
  if (current.includes(idea)) return { brief: current, mode: "same" };
  return { brief: `${current.trimEnd()}\n\n${idea}`, mode: "appended" };
}

/** The format follows an idea only while the person has not picked a format himself. */
export function formatAfterIdea<F extends string>(current: F, ideaFormat: F, chosenByPerson: boolean): F {
  return chosenByPerson ? current : ideaFormat;
}

/** A preset (tone, hint) is added to the person's text, never put in its place. Empty → the preset; already there → unchanged. */
export function addToText(current: string, preset: string): string {
  const p = preset.trim();
  if (!p) return current;
  if (!current.trim()) return p;
  if (current.includes(p)) return current;
  return `${current.trimEnd()}\n${p}`;
}

/** Stored pick → only ids still offered on the screen (the business's own materials and «Общее»), order kept, no duplicates. */
export function restorePick(raw: string | null, visible: ReadonlySet<string>): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return [...new Set(v.filter((x): x is string => typeof x === "string" && visible.has(x)))];
  } catch { return []; }
}

/** A material is shown and pickable for a business when it is that business's or nobody's («Общее»). */
export const ofBusiness = (a: { business?: Biz | null }, business: Biz) => !a.business || a.business === business;

/** `src`: the home request (launch / briefRef) the draft was written for; null = an ordinary studio visit. */
export type BriefDraft = { brief: string; ideaId: string | null; src: string | null };
export function readBriefDraft(raw: string | null): BriefDraft | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<BriefDraft>;
    if (typeof v?.brief !== "string" || !v.brief.trim()) return null;
    return { brief: v.brief.slice(0, 4000), ideaId: typeof v.ideaId === "string" ? v.ideaId : null, src: typeof v.src === "string" ? v.src : null };
  } catch { return null; }
}

export const readBiz = (raw: string | null): Biz | null => (raw === "polar" || raw === "homestory" ? raw : null);

/**
 * May the studio put this tab's draft back? Never over an idea or a «другой формат» proposal; over a home hand-off only when the draft
 * was written for that same request (a reload or «назад» keeps his edits; a NEW home request is never replaced by an old draft).
 */
export function mayRestoreDraft(d: BriefDraft | null, o: { initialBrief: string; idea: boolean; proposal: boolean; handoffKey: string | null; handoff: boolean }): boolean {
  if (!d || o.idea || o.proposal) return false;
  if (o.handoff) return o.handoffKey !== null && d.src === o.handoffKey;
  return !o.initialBrief;
}
