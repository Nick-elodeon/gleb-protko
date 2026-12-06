/**
 * «Лента Threads» → «Собрать неделю» through Social Assist's plan engine (SA Z1, components/threads-studio.tsx `generate`):
 * the request is `{ ideaCount: free slots, weeks: 1, networks: ['threads'], threadsWeek: { weekStart }, goal: threadsGoal(focus, …), language }`
 * and runs `runTwoStepPlan` with the free slots (strategist → judge → select → rewrite → slots → copywriter ×3 tries + shadow → pair judge).
 * Panel: the week's rhythm is the panel's (`content.threads_week`, 5 slots by default); with fewer than 3 free slots SA's minimum of 3 ideas is
 * asked and only the ideas that took a slot are kept.
 */
import type { Business } from "@/lib/db/schema";
import { getBrand } from "@/lib/posts";
import type { ThreadsLanguage, ThreadsSlot } from "../threads-rules";
import type { IdeaEngineMeta } from "../ie/schema";
import { ownInstagramStats, trendCardsForScoring } from "../d/idea-engine";
import { runTwoStepPlan } from "./two-step";
import { brandSnapshot } from "./panel-plan";
import type { IdeaV2, PlanTrendCard } from "./plan-v2";

/** SA lib/threads-studio-copy.ts, as is. */
export function threadsDefaultGoal(language: ThreadsLanguage, brandName: string, weekLabel: string): string {
  if (language === "en") return `A week of short Threads posts for ${brandName}, ${weekLabel}: useful, conversational, one idea per post.`;
  if (language === "lv") return `Nedēļa ar īsiem Threads ierakstiem zīmolam ${brandName}, ${weekLabel}: noderīgi, sarunvalodā, viena doma katrā ierakstā.`;
  return `Неделя коротких постов для Threads бренда ${brandName}, ${weekLabel}: полезно, разговорно, одна мысль в каждом посте.`;
}
export function threadsGoal(focus: string, language: ThreadsLanguage, brandName: string, weekLabel: string): string {
  const own = focus.trim();
  if (own.length >= 10) return own.slice(0, 1200);
  const base = threadsDefaultGoal(language, brandName, weekLabel);
  return own ? `${base} ${own}` : base;
}
/** SA fmtWeekDay: «7 дек.» / «7. dec.» / «Dec 7». */
const weekLabel = (language: ThreadsLanguage, weekStart: string) =>
  new Intl.DateTimeFormat(language === "lv" ? "lv-LV" : language === "en" ? "en-GB" : "ru-RU", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${weekStart}T00:00:00Z`));

export type SaThreadsPost = { slot: string; kind: ThreadsSlot["kind"]; hook: string; text: string; topicTag: string; photoBrief: string | null; pollOptions: string[] | null; replyIdea: string | null; ie: IdeaEngineMeta };

export async function saThreadsWeek(o: { business: Business; weekStart: string; language: ThreadsLanguage; focus: string; slots: ThreadsSlot[]; createdBy?: string | null }): Promise<SaThreadsPost[]> {
  const brand = await getBrand(o.business);
  const cards = await trendCardsForScoring(o.business).catch(() => []);
  const trends: PlanTrendCard[] = cards.map((c) => ({ id: c.id, brand: o.business, source: c.source, title: c.title, date: c.date, strength: c.strength, ...(c.note ? { note: c.note } : {}) }));
  const own = await ownInstagramStats(o.business).catch(() => null);
  const ideaCount = Math.max(3, Math.min(11, o.slots.length));
  const { plan } = await runTwoStepPlan({
    call: { business: o.business, createdBy: o.createdBy ?? null },
    input: { brand: o.business, ideaCount, weeks: 1, goal: threadsGoal(o.focus, o.language, brand.name, weekLabel(o.language, o.weekStart)), audienceNotes: "", language: o.language, networks: ["threads"], threadsWeek: { weekStart: o.weekStart } },
    snapshots: [brandSnapshot(o.business, brand as never, o.language)], brands: [o.business], research: "", trends, leaders: [], own: new Map(own ? [[o.business as string, own]] : []),
    threadsWeek: { weekStart: o.weekStart, slots: o.slots }, family: `threads:${o.weekStart}`,
  });
  const out: SaThreadsPost[] = [];
  const taken = new Set<number>();
  for (const idea of plan as (IdeaV2 & { slotIndex?: number })[]) {
    const ch = idea.ie.channels[0];
    if (idea.slotIndex === undefined || taken.has(idea.slotIndex) || !ch || ch.network !== "threads") continue;
    taken.add(idea.slotIndex);
    const slot = o.slots[idea.slotIndex]!;
    out.push({ slot: slot.key, kind: slot.kind, hook: (idea.ie.analysis.hook.text ?? idea.hook).slice(0, 120), text: ch.text, topicTag: ch.topicTag, photoBrief: ch.photoBrief, pollOptions: ch.pollOptions, replyIdea: ch.replyIdea, ie: idea.ie });
  }
  return out;
}
