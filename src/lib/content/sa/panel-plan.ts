/**
 * The panel's «Собрать неделю» through Social Assist's two-step plan (`two-step.ts` = SA `runTwoStepPlan`, text version 7):
 *   strategist (main tier, effort medium) → ~1.5× short ideas → judge (fast tier) + code scores → select (0.4 sell + 0.35 viral + 0.25 trend,
 *   brand / leader / network / ≤2 per hook type) → one rewrite pass for ideas under 60 → copywriter (fast tier, effort low) for the chosen ideas
 *   + shadow copywriter (main tier) → blind pair judge → the better texts.
 * What the panel adds around it (storage, not behaviour): the brand's weekly grid (slots) and its languages. Slots of one language are planned
 * together, at most 16 per call (SA's maximum plan size); the calls of one business run side by side. The chosen ideas take the slots
 * (`assignPanelSlots`), every idea is stored as a plan idea with `details.ie` (scores, analysis, Instagram / Facebook / Threads texts),
 * and `finishPlanBusiness` writes the analysis rows and the Threads children exactly as before.
 */
import type { Business } from "@/lib/db/schema";
import type { Actor } from "@/lib/mutate";
import { getBrand } from "@/lib/posts";
import { ethicsFor } from "../health-claims";
import { ruShareOf } from "../d/plan-mix";
import { addDaysYmd, daysBetween, type IdeaDraft, type PillarKey, type Rubric, type Slot } from "../d/pure";
import type { PlanWindowFacts } from "../d/plan-data";
import { ownInstagramStats, trendCardsForScoring, youtubeStrength, type PlanLeader } from "../d/idea-engine";
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { trendCardStrength } from "../ie/scores";
import { nicheTag } from "../d/trends-youtube";
import { ymd } from "@/lib/time";
import type { IdeaNetwork } from "../ie/taxonomy";
import { runTwoStepPlan, PlanPipelineError } from "./two-step";
import type { PlanBrandSnapshot } from "./prompts";
import type { IdeaV2, PlanTrendCard } from "./plan-v2";
import { upcomingOccasionsFor } from "@/lib/content-core/seasonal";

export const MAX_IDEAS_PER_CALL = 16;
export const MIN_IDEAS_PER_CALL = 3;
/** Calls of one business at the same time (two languages of one week run side by side). */
const PARALLEL = 2;

export type SaGroup = { language: "lv" | "ru"; from: string; days: number; slots: Slot[] };

/** Languages of the slots: the RU share of the brand spread evenly over the window (the main language — LV — is the majority). */
export function slotLanguages(slots: readonly Slot[], ruShare: number): ("lv" | "ru")[] {
  const share = Math.max(0, Math.min(1, ruShare));
  // stories and posts are more numerous than Reels: spread inside each format so every format has both languages
  const out: ("lv" | "ru")[] = new Array(slots.length).fill("lv");
  const byFormat = new Map<string, number[]>();
  slots.forEach((s, i) => byFormat.set(s.format, [...(byFormat.get(s.format) ?? []), i]));
  let carry = 0;
  for (const idx of byFormat.values()) {
    idx.forEach((i, k) => { const before = Math.floor(k * share + carry), after = Math.floor((k + 1) * share + carry); if (after > before) out[i] = "ru"; });
    carry = (carry + idx.length * share) % 1;
  }
  return out;
}

/** Slots grouped by language, then cut into runs of whole weeks of at most MAX_IDEAS_PER_CALL slots. */
export function saGroups(slots: readonly Slot[], languages: readonly ("lv" | "ru")[], from: string, days: number): SaGroup[] {
  const end = addDaysYmd(from, days);
  const out: SaGroup[] = [];
  for (const language of ["lv", "ru"] as const) {
    const mine = slots.filter((_, i) => languages[i] === language).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    let cur: Slot[] = [];
    const flush = () => {
      if (!cur.length) return;
      const gFrom = cur[0]!.date < from ? from : cur[0]!.date;
      const last = cur[cur.length - 1]!.date;
      out.push({ language, from: gFrom, days: Math.max(1, Math.min(daysBetween(gFrom, end), daysBetween(gFrom, last) + 1)), slots: cur });
      cur = [];
    };
    for (const s of mine) {
      // a new call starts when the group is full; it starts on a Monday boundary when possible (weeks stay whole)
      if (cur.length >= MAX_IDEAS_PER_CALL) flush();
      cur.push(s);
    }
    flush();
  }
  return out;
}

/** The brand block of SA (`GenerationBrandSnapshot.kit`) from the panel's brand: voice, about, rules, forbidden claims, CTAs, the brand's ethics. */
export function brandSnapshot(business: Business, brand: { name: string; tone: string; about: string; forbiddenClaims: string; kitRules: string; ctas: Record<string, string>; websiteUrl: string | null; locale: string | null; defaultLanguages?: string[] | null }, language: string): PlanBrandSnapshot {
  return {
    slug: business, name: brand.name, locale: language, websiteUrl: brand.websiteUrl ?? null,
    kit: { voice: brand.tone, about: brand.about.slice(0, 1500), rules: brand.kitRules.slice(0, 1500), forbiddenClaims: brand.forbiddenClaims, ctas: brand.ctas, ethics: ethicsFor(business), languages: brand.defaultLanguages ?? [] },
  };
}

/** SA readPlanResearch: the brand's knowledge (documents and lessons) as JSON lines; the panel also adds its calendar of occasions and seasons. */
export function researchText(w: PlanWindowFacts, business: Business, from: string, days: number): string {
  const to = addDaysYmd(from, days);
  const lines = [
    ...w.knowledge.slice(0, 12).map((k) => JSON.stringify({ brand: business, title: k.title, text: k.text })),
    ...w.occasions.filter((o) => o.date >= from && o.date < to).map((o) => JSON.stringify({ brand: business, occasion: o.name, date: o.date, hint: o.starter })),
    ...(w.seasons ?? []).filter((s) => s.from < to && s.to >= from).map((s) => JSON.stringify({ brand: business, season: s.name, from: s.from, to: s.to, hint: s.hint, ...(s.lang ? { onlyLanguage: s.lang } : {}) })),
  ];
  return lines.join("\n\n").slice(0, 24_000);
}

/** Panel rubric of an SA idea: the rubric whose label shares the most words with its category and title; among equals the less used one. */
export function rubricFor(idea: { category: string; title: string }, format: string, rubrics: readonly Rubric[], used: Map<string, number>): Rubric | null {
  const words = (t: string) => new Set(t.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((x) => x.length > 3).map((x) => x.slice(0, 5)));
  const mine = words(`${idea.category} ${idea.title}`);
  const fit = rubrics.filter((r) => r.share > 0 && (!r.formats?.length || r.formats.includes(format as never)));
  const pool = fit.length ? fit : rubrics.filter((r) => r.share > 0);
  let best: Rubric | null = null, bestScore = -Infinity;
  for (const r of pool) {
    let shared = 0; for (const x of words(`${r.label} ${r.key}`)) if (mine.has(x)) shared++;
    const score = shared * 10 - (used.get(r.key) ?? 0) / Math.max(0.05, r.share);
    if (score > bestScore) { best = r; bestScore = score; }
  }
  return best;
}

/** One SA idea in its slot → the panel's plan idea (details.ie keeps every text and score). */
export function draftOfSaIdea(idea: IdeaV2 & { slotIndex?: number }, slot: Slot, language: "lv" | "ru", rubric: Rubric | null, leaders: readonly PlanLeader[]): IdeaDraft {
  const instagram = idea.ie.channels.find((c) => c.network === "instagram");
  const leader = idea.ie.leaderId ? leaders.find((l) => l.leaderId === idea.ie.leaderId || l.id === idea.ie.leaderId) : undefined;
  const ie = leader ? { ...idea.ie, leaderId: leader.leaderId } : (({ lineage: _l, leaderId: _i, ...rest }) => rest)(idea.ie);
  return {
    date: slot.date, time: slot.time, format: slot.format, rubric: rubric?.key ?? "", pillar: (rubric?.pillar ?? "experience") as PillarKey,
    title: idea.title.slice(0, 200), hook: idea.hook.slice(0, 600), cta: idea.cta.slice(0, 200), why: idea.ie.analysis.whyItWorks ?? "",
    source: "plan", placeholder: false,
    details: {
      generator: "sa_two_step", language, caption_draft: instagram?.text ?? "", audience: idea.audience, emotion: idea.emotion, proof: idea.proof,
      category: idea.category, buyer_stage: idea.buyerStage, ie, ...(leader ? { parentIdeaId: leader.ideaId } : {}),
    },
  };
}

const clean = (value: string) => value.replace(/\s+/gu, " ").trim();
/**
 * SA src/lib/plan-auto-goal.ts `automaticPlanGoal` (business brands), as is: the goal used when the owner leaves it empty — brand name,
 * niche keywords and the occasions within the plan horizon (the panel's per-business occasions: Polar without retail days).
 */
export function automaticPlanGoal(input: { business: Business; name: string; keywords: string[]; weeks: number; language: "lv" | "ru" | "en"; today: Date }): string {
  const { language, weeks } = input;
  const names = [clean(input.name || input.business)].filter(Boolean);
  const niche = [...new Set(input.keywords.map(clean).filter(Boolean))].slice(0, 6);
  const occasions = upcomingOccasionsFor(input.business as never, input.today, Math.max(7, weeks * 7), 3).map((item) => item.name[language]);
  const brandPart = names.join(", ");
  const nicheJoined = niche.join(", ");
  const occasionJoined = occasions.join(", ");
  const span = { ru: `${weeks} нед.`, en: `${weeks} wk`, lv: `${weeks} ned.` }[language];
  if (language === "ru") return [`Регулярный контент на ${span}${brandPart ? ` для ${brandPart}` : ""}: знакомство, выбор и решение покупателя.`, nicheJoined && `Тематика: ${nicheJoined}.`, occasionJoined && `Ближайшие поводы: ${occasionJoined}.`].filter(Boolean).join(" ");
  if (language === "lv") return [`Regulārs saturs ${span}${brandPart ? ` zīmolam ${brandPart}` : ""}: iepazīšanās, izvēle un lēmums.`, nicheJoined && `Tēmas: ${nicheJoined}.`, occasionJoined && `Tuvākie notikumi: ${occasionJoined}.`].filter(Boolean).join(" ");
  return [`Regular content for ${span}${brandPart ? ` for ${brandPart}` : ""}: awareness, consideration and decision.`, nicheJoined && `Topics: ${nicheJoined}.`, occasionJoined && `Upcoming occasions: ${occasionJoined}.`].filter(Boolean).join(" ");
}

/** SA readPlanTrends: cards younger than 45 days, 8 per brand, deduplicated by id. */
export const SA_TRENDS_PER_BRAND = 8;
export const SA_TREND_MAX_DAYS = 45;
/**
 * SA `readPlanTrends` on the panel's sources, in SA's order: manual (the owner's), niche, competitors (none until Meta review), video
 * (the niche's YouTube), then the country's general ones. Strength is the card's own signal (`trendCardStrength`); SA ages it later
 * (`trendFreshness` in prepareScoresV2), so it is not aged twice here. Health sentences never pass. Never throws.
 */
export async function saPlanTrends(business: Business, now = new Date()): Promise<PlanTrendCard[]> {
  try {
    const since = new Date(now.getTime() - SA_TREND_MAX_DAYS * 86_400_000);
    const C = schema.trendCards, M = schema.manualTrends, V = schema.viralVideos;
    const [cards, manual, vids] = await Promise.all([
      db().select().from(C).where(and(inArray(C.level, ["general", "niche", "manual", "video"]), ne(C.status, "hidden"), gte(C.observedAt, since), or(eq(C.business, business), isNull(C.business)), or(isNull(C.expiresAt), gte(C.expiresAt, now)))).orderBy(desc(C.observedAt)).limit(80),
      db().select().from(M).where(and(or(eq(M.business, business), isNull(M.business)), gte(M.createdAt, since))).orderBy(desc(M.createdAt)).limit(20),
      db().select({ id: V.id, title: V.title, network: V.network, velocity: V.velocity, publishedAt: V.publishedAt, fetchedAt: V.fetchedAt }).from(V)
        .where(and(eq(V.brandSafe, true), gte(V.fetchedAt, since), sql`${V.tags} @> ${JSON.stringify([nicheTag(business)])}::jsonb`)).orderBy(sql`${V.velocity} desc nulls last`).limit(20).catch(() => []),
    ]);
    const card = (id: string, source: string, title: string, date: string, strength: number, note?: string): PlanTrendCard => ({ id, brand: business, source, title: title.slice(0, 120), date, strength, ...(note ? { note: note.slice(0, 160) } : {}) });
    const evOf = (r: typeof cards[number]) => (r.evidence ?? {}) as { traffic?: unknown; date?: unknown };
    const fromRow = (r: typeof cards[number]) => card(r.id, r.kind, r.title, typeof evOf(r).date === "string" ? String(evOf(r).date) : ymd(r.observedAt), trendCardStrength({ source: r.kind, traffic: typeof evOf(r).traffic === "string" ? String(evOf(r).traffic) : undefined, note: r.level === "manual" ? "manual" : undefined }));
    const pooled: PlanTrendCard[] = [
      ...manual.map((m) => card(m.id, m.network, m.title, ymd(m.createdAt), trendCardStrength({ source: "tiktok", note: "manual" }), m.note ?? undefined)),
      ...cards.filter((r) => r.level === "manual").map(fromRow),
      ...cards.filter((r) => r.level === "niche" && r.business === business).map(fromRow),
      ...vids.filter((v) => v.title.trim()).map((v) => card(v.id, v.network || "youtube", v.title, ymd(v.publishedAt ?? v.fetchedAt), youtubeStrength(v.velocity))),
      ...cards.filter((r) => r.level === "video").map(fromRow),
      ...cards.filter((r) => r.level === "general" || (r.level === "niche" && r.business !== business)).map(fromRow),
    ];
    const seen = new Set<string>();
    return pooled.filter((c) => {
      const time = Date.parse(c.date);
      if (seen.has(c.id) || textHasSpecialCategory(`${c.title} ${c.note ?? ""}`) || (Number.isFinite(time) && now.getTime() - time > SA_TREND_MAX_DAYS * 86_400_000)) return false;
      seen.add(c.id); return true;
    }).slice(0, SA_TRENDS_PER_BRAND);
  } catch { return []; }
}

export type SaWindowResult = { drafts: IdeaDraft[]; filled: number; empty: Slot[]; notes: string[] };

/**
 * All free slots of one business through SA's pipeline. Never throws for a model failure: a call that fails leaves its slots in `empty`
 * (the caller fills them with the rubric rotation) and a note. A spent budget stops the remaining calls.
 */
export async function planWindowSa(o: { runId: string; business: Business; w: PlanWindowFacts; from: string; days: number; goal: string; networks: IdeaNetwork[]; actor: Actor; leaders: PlanLeader[]; now?: Date }): Promise<SaWindowResult> {
  const brand = await getBrand(o.business);
  const kit = (brand.kitAssets ?? {}) as Record<string, unknown>;
  const languages = slotLanguages(o.w.slots, ruShareOf((brand.defaultLanguages ?? []) as string[], kit.ruShare, o.business as "polar" | "homestory"));
  const groups = saGroups(o.w.slots, languages, o.from, o.days);
  // the cards are read once (with a one-off refresh when there is none at all), then picked the SA way
  await trendCardsForScoring(o.business, o.now).catch(() => []);
  const trends = await saPlanTrends(o.business, o.now);
  const own = await ownInstagramStats(o.business).catch(() => null);
  const ownMap = new Map(own ? [[o.business as string, own]] : []);
  const leaders = o.leaders.map((l) => ({ ...l, brand: o.business as string }));
  const ownGoal = o.goal.trim().length >= 10 ? o.goal.trim() : "";
  const used = new Map<string, number>(Object.entries(o.w.history ?? {}));
  const drafts: IdeaDraft[] = [];
  const empty: Slot[] = [];
  const notes: string[] = [];
  let stop = false, leaderGiven = false;

  const runGroup = async (g: SaGroup, gi: number) => {
    if (stop) { empty.push(...g.slots); return; }
    const count = Math.max(MIN_IDEAS_PER_CALL, Math.min(MAX_IDEAS_PER_CALL, g.slots.length));
    const weeks = Math.max(1, Math.ceil(g.days / 7));
    // F: an empty goal becomes SA's automatic goal (brand + topics + upcoming occasions), in the language of the ideas
    const goal = ownGoal || automaticPlanGoal({ business: o.business, name: brand.name, keywords: (brand.nicheKeywords ?? []) as string[], weeks, language: g.language, today: new Date(`${g.from}T00:00:00Z`) });
    const specSlots = g.slots.map((s) => ({ day: Math.max(0, daysBetween(g.from, s.date)), time: s.time, format: s.format }));
    // leaders: only the first call of the business develops them (1 improved + 2 similar per leader, as SA asks once per plan)
    const myLeaders = !leaderGiven ? leaders.slice(0, Math.floor(count / 4)) : [];
    if (myLeaders.length) leaderGiven = true;
    try {
      const { plan } = await runTwoStepPlan({
        call: { business: o.business, entity: { type: "plan_run", id: o.runId }, createdBy: o.actor.kind === "user" ? o.actor.id ?? null : null },
        input: { brand: o.business, ideaCount: count, weeks, goal: goal.slice(0, 1200), audienceNotes: "", language: g.language, networks: o.networks },
        snapshots: [brandSnapshot(o.business, brand as never, g.language)], brands: [o.business],
        research: researchText(o.w, o.business, g.from, g.days), trends, leaders: myLeaders, own: ownMap, family: o.runId, now: o.now,
        slots: { slots: specSlots },
      });
      const taken = new Set<number>();
      for (const idea of plan as (IdeaV2 & { slotIndex?: number })[]) {
        if (idea.slotIndex === undefined || taken.has(idea.slotIndex)) continue;
        taken.add(idea.slotIndex);
        const slot = g.slots[idea.slotIndex]!;
        const rubric = rubricFor(idea, slot.format, o.w.rubrics, used);
        if (rubric) used.set(rubric.key, (used.get(rubric.key) ?? 0) + 1);
        drafts.push(draftOfSaIdea(idea, slot, g.language, rubric, myLeaders));
      }
      g.slots.forEach((s, i) => { if (!taken.has(i)) empty.push(s); });
    } catch (e) {
      if ((e as Error).name === "AiUnavailable") stop = true;
      empty.push(...g.slots);
      notes.push(`Часть плана (${g.language.toUpperCase()}, с ${g.from}): ${e instanceof PlanPipelineError ? "ИИ не дал годного ответа" : (e as Error).message.slice(0, 120)} — ротация рубрик.`);
      console.warn("[plan:sa] group", gi, (e as Error).message);
    }
  };
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(PARALLEL, groups.length) }, async () => { while (next < groups.length) { const i = next++; await runGroup(groups[i]!, i); } }));
  drafts.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
  return { drafts, filled: drafts.length, empty, notes };
}
