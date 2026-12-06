/**
 * Idea engine on the panel's content plan (ported from Social Assist docs/design/IDEA-ENGINE.md IE1–IE3, adapted to businesses).
 * The plan path stays the same (`plan.ts` → generator → code selection → `finishPlanBusiness`); a run with `params.ie` adds:
 *   1. leaders of the business go to the generator («Развитие лидера», agent `content_idea_generator_ie`);
 *   2. `enrichPlanIdeas`: the analyst (analysis card + Facebook / Threads drafts) and the judge (fast tier, rubric 1–5) for the
 *      chosen ideas, then the code computes the three scores (scoreV1: trend cards T1…Tn + deterministic word match, the brand's own
 *      Instagram posts from `media_insights` with shrinkage K = 8, rank stretch, cap 70 without data) and stores `details.ie`;
 *   3. `writeIdeaEngineRows` (inside `finishPlanBusiness`): `idea_analysis`, the Threads children (source `threads`), lineage columns.
 * Every model failure leaves the idea as it was (no `ie`): the plan never fails because of the idea engine.
 */
import { and, desc, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { runAgent } from "@/lib/ai";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import type { Actor, withTx } from "@/lib/mutate";
import { parseRigaLocal, ymd } from "@/lib/time";
import { normalizeAnalysis, ideaEngineMeta, parseIdeaEngineMeta, type AnalysisCard, type IdeaEngineMeta, type ThreadsChannel } from "../ie/schema";
import { blendOwnData, ownDataFor, ownPostStats, type OwnPost, type OwnPostStats } from "../ie/own-data";
import { finalizePlanScores, planValue, rawScores, scoreBasisOf, trendCardStrength, trendFreshness, type RawScores, type Rubric as ScoreRubric } from "../ie/scores";
import { matchTrendCards, mergeTrendRefs, type MatchCard } from "../ie/trend-match";
import { buildChannels, instagramTextOf, threadsChildDetails, threadsSlotFor, weekStartOf } from "../ie/channels";
import { leaderReasons, type LeaderBrief } from "../ie/outcomes";
import { IE_POLICY_VERSION, IE_TEXT_VERSION, ideaNetworks, isOneOf, measureFormatOf, type IdeaNetwork, type PanelFormat } from "../ie/taxonomy";
import { THREADS_WEEK_FULL, threadsWeekOf } from "../threads-rules";
import { getSetting } from "@/lib/settings";
import { emotionAllowed } from "../health-claims";
import { nicheTag } from "./trends-youtube";
// types only: the agents module imports agents.ts, which imports plan-data.ts, which imports this file
import type { AnalystInput, AnalystOutput, JudgeInput, JudgeOutput, LeaderFact, RewriteInput, RewriteOutput } from "./idea-engine-agents";
import type { IdeaDraft } from "./pure";

type Idea = typeof schema.contentIdeas.$inferSelect;
export const DEFAULT_IE_NETWORKS: IdeaNetwork[] = ["instagram", "facebook", "threads"];
export const normalizeNetworks = (v: unknown): IdeaNetwork[] => {
  const list = (Array.isArray(v) ? v : []).filter((x): x is IdeaNetwork => isOneOf(ideaNetworks, x));
  return [...new Set<IdeaNetwork>(["instagram", ...list])];
};

// ------------------------------------------------------------------ trend cards of a business (T1…Tn)

export type PlanTrendCard = { id: string; code: string; business: Business | null; title: string; source: string; date: string; strength: number; note?: string };
export const TREND_CARDS_IN_PLAN = 12;
/** Niche YouTube videos among the plan's trend cards (the rest are search / wiki / manual cards). */
export const YOUTUBE_IN_PLAN = 4;
/** Strength of a niche video from its views per hour: ~40 for a quiet one, ~70 for 100k views a day. */
export const youtubeStrength = (velocity: number | null | undefined) => trendCardStrength({ source: "youtube", traffic: String(Math.max(0, Math.round((velocity ?? 0) * 24))) });
const TREND_DAYS = 14;

/**
 * Fresh trend cards of the business (its niche, manual and video cards first, then the country's general ones) and the owner's manual
 * trends of the last two weeks. Strength = the card's own signal × freshness e^(−days/14). Health sentences never pass.
 */
export async function planTrendCards(business: Business, now = new Date()): Promise<PlanTrendCard[]> {
  const C = schema.trendCards;
  const since = new Date(now.getTime() - TREND_DAYS * 86_400_000);
  const rows = await db().select().from(C).where(and(
    inArray(C.level, ["general", "niche", "manual", "video"]), ne(C.status, "hidden"), gte(C.observedAt, since),
    or(eq(C.business, business), isNull(C.business)), or(isNull(C.expiresAt), gte(C.expiresAt, now)),
  )).orderBy(desc(C.observedAt)).limit(60);
  const M = schema.manualTrends;
  const manual = await db().select().from(M).where(and(or(eq(M.business, business), isNull(M.business)), gte(M.createdAt, since))).orderBy(desc(M.createdAt)).limit(10);
  const out: Omit<PlanTrendCard, "code">[] = [];
  for (const r of rows) {
    if (textHasSpecialCategory(r.title)) continue;
    const ev = (r.evidence ?? {}) as { traffic?: unknown; date?: unknown };
    const date = typeof ev.date === "string" ? ev.date : ymd(r.observedAt);
    const base = trendCardStrength({ source: r.kind, traffic: typeof ev.traffic === "string" ? ev.traffic : undefined, note: r.level === "manual" ? "manual" : undefined });
    out.push({ id: r.id, business: r.business, title: r.title.slice(0, 200), source: r.kind, date, strength: Math.round(base * trendFreshness(date, now)) });
  }
  for (const m of manual) {
    if (textHasSpecialCategory(`${m.title} ${m.note ?? ""}`)) continue;
    const date = ymd(m.createdAt);
    out.push({ id: m.id, business: m.business, title: m.title.slice(0, 200), source: m.network, date, note: m.note?.slice(0, 200) ?? undefined, strength: Math.round(trendCardStrength({ source: "tiktok", note: "manual" }) * trendFreshness(date, now)) });
  }
  // YouTube videos of the business's niche (trends-youtube.ts, tagged `~niche:<business>`): a fast-growing video is a trend card of
  // the business too. Only brand-safe ones, by views per hour; the other brand's niche never comes in.
  const V = schema.viralVideos;
  const vids = await db().select({ id: V.id, title: V.title, network: V.network, velocity: V.velocity, publishedAt: V.publishedAt, fetchedAt: V.fetchedAt }).from(V)
    .where(and(eq(V.brandSafe, true), gte(V.fetchedAt, since), sql`${V.tags} @> ${JSON.stringify([nicheTag(business)])}::jsonb`))
    .orderBy(sql`${V.velocity} desc nulls last`).limit(YOUTUBE_IN_PLAN * 3).catch(() => []);
  let nv = 0;
  for (const v of vids) {
    if (nv >= YOUTUBE_IN_PLAN || !v.title.trim() || textHasSpecialCategory(v.title)) continue;
    const date = ymd(v.publishedAt ?? v.fetchedAt);
    out.push({ id: v.id, business, title: v.title.slice(0, 200), source: v.network || "youtube", date, strength: Math.round(youtubeStrength(v.velocity) * trendFreshness(date, now)) });
    nv++;
  }
  // the business's own cards first, then the strongest general ones
  const own = out.filter((c) => c.business === business).sort((a, b) => b.strength - a.strength);
  const general = out.filter((c) => c.business === null).sort((a, b) => b.strength - a.strength);
  return [...own, ...general].slice(0, TREND_CARDS_IN_PLAN).map((c, i) => ({ ...c, code: `T${i + 1}` }));
}

/**
 * Trend cards for scoring. With no fresh card at all (the morning rule `content.trends_refresh` is off by default and nobody pressed
 * «Обновить» on the Trends page) the sources are read once first — no AI, open sources only, at most 60 s — so «Трендовость» has
 * real cards behind it. Still nothing → [] and the scores say honestly «нет карточек трендов».
 */
export async function trendCardsForScoring(business: Business, now = new Date()): Promise<PlanTrendCard[]> {
  const cards = await planTrendCards(business, now).catch(() => [] as PlanTrendCard[]);
  if (cards.length || process.env.NODE_ENV === "test") return cards;
  try {
    const { refreshTrends } = await import("./trends");
    await Promise.race([refreshTrends({ now, businesses: [business] }), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), 60_000).unref?.())]);
  } catch (e) { console.warn("[idea-engine] trends refresh", business, (e as Error).message); }
  return planTrendCards(business, now).catch(() => [] as PlanTrendCard[]);
}

// ------------------------------------------------------------------ the brand's own Instagram posts (media_insights, read-only)

const ownCache = new Map<string, { at: number; stats: OwnPostStats }>();
const OWN_TTL_MS = 10 * 60_000;
export const resetOwnStatsCache = () => ownCache.clear();
const mediaFormat = (mediaType: string | null) => (/REEL/i.test(mediaType ?? "") ? "reel" : /STORY/i.test(mediaType ?? "") ? "story" : "feed");

/**
 * Likes and comments of the brand's last ≤100 Instagram posts, as the insights sync stored them (`media_insights`): no Meta call here,
 * no new permissions. Stories are left out (no likes). Cached 10 minutes per business.
 */
export async function ownInstagramStats(business: Business, now = Date.now()): Promise<OwnPostStats> {
  const hit = ownCache.get(business);
  if (hit && now - hit.at < OWN_TTL_MS) return hit.stats;
  const I = schema.mediaInsights;
  const rows = await db().select({ mediaType: I.mediaType, likes: I.likes, comments: I.comments }).from(I)
    .where(and(eq(I.business, business), eq(I.channel, "instagram"))).orderBy(sql`${I.postedAt} desc nulls last`).limit(100);
  const posts: OwnPost[] = rows.filter((r) => mediaFormat(r.mediaType) !== "story").map((r) => ({ format: mediaFormat(r.mediaType), likes: r.likes, comments: r.comments }));
  const stats = ownPostStats(posts);
  ownCache.set(business, { at: now, stats });
  return stats;
}

// ------------------------------------------------------------------ leaders for the next plan

export type PlanLeader = LeaderBrief & { leaderId: string };

/** The newest unused leader of the business (one per plan: 1 improved + 2 similar ideas are asked for it). */
export async function readPlanLeaders(business: Business, max = 1): Promise<PlanLeader[]> {
  const L = schema.ideaLeaders, I = schema.contentIdeas;
  const rows = await db().select({ l: L, idea: I }).from(L).innerJoin(I, eq(I.id, L.ideaId))
    .where(and(eq(L.business, business), eq(L.status, "candidate"), eq(I.business, business))).orderBy(desc(L.createdAt), desc(L.liftShrunk)).limit(max);
  return rows.map(({ l, idea }) => {
    const a = parseIdeaEngineMeta(idea.details)?.analysis;
    return {
      leaderId: l.id, id: l.id, brand: business, ideaId: idea.id, network: l.network, format: l.format, lift: l.lift, title: idea.title, hook: idea.hook,
      hookType: a?.hook.type ?? null, topicClass: a?.topicClass ?? null, motive: a?.motive ?? null, reasons: (l.reasons ?? []) as LeaderBrief["reasons"],
    };
  });
}
export const leaderFacts = (leaders: readonly PlanLeader[]): LeaderFact[] => leaders.map((l, i) => ({
  ref: `L${i + 1}`, network: l.network, format: l.format, title: l.title.slice(0, 200), hook: l.hook.slice(0, 300), times_better: Math.round(l.lift * 10) / 10,
  first_phrase_type: l.hookType, topic: l.topicClass, motive: l.motive, possible_reasons: l.reasons.map((r) => `${r.kind}: ${r.value}`).slice(0, 4),
}));

// ------------------------------------------------------------------ analysis core (plan ideas, alternatives, stored ideas)

const ANALYST_CHUNK = 8;
const JUDGE_CHUNK = 12;
/** Analyst / judge chunks run side by side, at most this many at a time (a plan with alternatives has ~3× the ideas). */
const PARALLEL = 3;
type Details = Record<string, unknown> & { generator?: string; caption_draft?: string; language?: string; format_plan?: Parameters<typeof instagramTextOf>[2]; lineage?: string; leader_ref?: string; alternatives?: unknown[] };

/** One idea for the analyst. `texts: false` = analysis only (an alternative of a slot): no Facebook / Threads drafts are written. */
export type AnalyseItem = AnalystInput["ideas"][number];
export type ScoredItem = {
  n: number; card: AnalysisCard; raw: RawScores; rubric: ScoreRubric | null; out: AnalystOutput["ideas"][number];
  trends: IdeaEngineMeta["scoreBasis"]["trends"]; nOwn: number; ownLift: { format: string; lift: number } | undefined;
};
type AnalyseCtx = { ref: { type: string; id: string }; key: string; inputId: string; business: Business; networks: IdeaNetwork[]; actor: Actor; cards: PlanTrendCard[]; own: OwnPostStats | null };

async function pooled<T>(tasks: (() => Promise<T>)[], limit = PARALLEL): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, async () => { while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); } }));
  return out;
}

/**
 * The analyst (card + drafts) and the judge (rubric 1–5) for any list of ideas of ONE business, then the raw scores by code
 * (trend cards of this business only, its own Instagram posts). Never throws for a model problem: an idea without an answer is
 * simply missing from `scored`.
 */
export async function analyseItems(c: AnalyseCtx, items: AnalyseItem[]): Promise<{ scored: Map<number, ScoredItem>; judge: "ok" | "unavailable"; analystNote?: string }> {
  const byCode = new Map(c.cards.map((t) => [t.code, t]));
  const analysed = new Map<number, AnalystOutput["ideas"][number]>();
  let analystNote: string | undefined;
  const chunks = Array.from({ length: Math.ceil(items.length / ANALYST_CHUNK) }, (_, k) => items.slice(k * ANALYST_CHUNK, (k + 1) * ANALYST_CHUNK));
  await pooled(chunks.map((part, k) => async () => {
    const input: AnalystInput = { planRunId: c.inputId, business: c.business as AnalystInput["business"], chunk: Math.min(20, k), networks: c.networks, ideas: part, trends: c.cards.map((t) => ({ code: t.code, title: t.title, source: t.source })) };
    try {
      const r = await runAgent<AnalystInput, AnalystOutput>("content_idea_analyst", c.ref, input, c.actor, { business: c.business, idempotencyKey: `ie-analyst:${c.key}:${k}`, noManualStep: true });
      if (r.mode === "ai" && r.output) { for (const x of r.output.ideas) if (part.some((p) => p.n === x.n)) analysed.set(x.n, x); }
      else analystNote = r.reasonText ?? "ИИ не разобрал идеи";
    } catch (e) { analystNote = (e as Error).message.slice(0, 120); }
  }));
  const rubrics = new Map<number, ScoreRubric>();
  let judge: "ok" | "unavailable" = "ok";
  const judged = items.filter((i) => analysed.has(i.n));
  const jchunks = Array.from({ length: Math.ceil(judged.length / JUDGE_CHUNK) }, (_, k) => judged.slice(k * JUDGE_CHUNK, (k + 1) * JUDGE_CHUNK));
  await pooled(jchunks.map((part, k) => async () => {
    const input: JudgeInput = { planRunId: c.inputId, business: c.business as JudgeInput["business"], chunk: Math.min(20, k), items: part.map((i) => ({ n: i.n, format: i.format, title: i.title, first_phrase: i.hook, cta: i.cta, text: i.caption.slice(0, 500) })) };
    try {
      const r = await runAgent<JudgeInput, JudgeOutput>("content_idea_judge", c.ref, input, c.actor, { business: c.business, idempotencyKey: `ie-judge:${c.key}:${k}`, noManualStep: true });
      if (r.mode === "ai" && r.output) for (const x of r.output.scores) { const { n, ...rest } = x; rubrics.set(n, rest); }
      else judge = "unavailable";
    } catch { judge = "unavailable"; }
  }));
  const scored = new Map<number, ScoredItem>();
  for (const item of items) {
    const out0 = analysed.get(item.n);
    if (!out0) continue;
    // an alternative is analysed only: drafts it may still have written are never kept
    const out = item.texts === false ? { ...out0, facebook: null, threads: null } : out0;
    const card0 = normalizeAnalysis(out.analysis, { knownTrendIds: new Set(byCode.keys()) });
    // Polar never aims at anxiety or anger (pressure, experts 06.12 П-1 §4)
    const card = emotionAllowed(c.business, card0.emotionKind) ? card0 : { ...card0, emotionKind: null };
    const modelIds = card.trendRefs.map((code) => byCode.get(code)!.id);
    const matches = matchTrendCards({ brand: c.business, title: item.title, hook: item.hook, category: item.rubric, topicClass: card.topicClass, extra: [item.caption.slice(0, 300)] }, c.cards.map((t): MatchCard => ({ id: t.id, brand: t.business, title: t.title, note: t.note, strength: t.strength })));
    const refs = mergeTrendRefs(modelIds, matches);
    const used = refs.map((id) => c.cards.find((t) => t.id === id)!).filter(Boolean);
    card.trendRefs = refs;
    const rubric = rubrics.get(item.n) ?? null;
    let raw = rawScores(card, rubric, used.map((t) => t.strength));
    const ownData = ownDataFor(c.own, measureFormatOf("instagram", item.format));
    if (ownData) raw = { ...raw, viral: blendOwnData(raw.viral, ownData.viral, ownData.nOwn), sell: blendOwnData(raw.sell, ownData.sell, ownData.nOwn) };
    scored.set(item.n, {
      n: item.n, card, raw, rubric, out, nOwn: ownData?.nOwn ?? 0, ownLift: ownData?.lift != null ? { format: ownData.format, lift: Math.round(ownData.lift * 10) / 10 } : undefined,
      trends: used.map((t) => ({ id: t.id, title: t.title.slice(0, 120), source: t.source.slice(0, 24), via: modelIds.includes(t.id) ? "model" as const : "keywords" as const })),
    });
  }
  return { scored, judge, analystNote };
}

/** `details.ie` of one analysed idea (validated; null if the shape is off). */
function ieOf(p: ScoredItem, scores: IdeaEngineMeta["scores"], o: { family: string; format: PanelFormat; instagramText: string; networks: IdeaNetwork[]; business: Business; noTrends: boolean; planLeader?: boolean; lineage?: { lineage: NonNullable<IdeaEngineMeta["lineage"]>; leaderId: string } }): { ie: IdeaEngineMeta | null; dropped: number } {
  const { channels, dropped } = buildChannels({ format: o.format, instagramText: o.instagramText, facebook: p.out.facebook, threads: p.out.threads, networks: o.networks, business: o.business });
  const ie = {
    policy: IE_POLICY_VERSION, textVersion: IE_TEXT_VERSION, family: o.family.slice(0, 64), mix: o.lineage ? "pattern" as const : p.out.mix,
    ...(o.lineage ? o.lineage : {}), ...(o.planLeader ? { planLeader: true } : {}),
    channels, analysis: p.card, scores,
    scoreBasis: scoreBasisOf(p.raw, { judge: p.rubric ? "ok" : "unavailable", rubric: p.rubric, trends: p.trends, nOwn: p.nOwn, own: p.ownLift, noTrends: o.noTrends }),
  };
  const parsed = ideaEngineMeta.safeParse(ie);
  return { ie: parsed.success ? parsed.data : null, dropped: dropped.length };
}

/** `details.ie` of a stored idea analysed again («Разобрать идею», «Оценить неделю»). */
export function ieOfStored(p: ScoredItem, scores: IdeaEngineMeta["scores"], o: { family: string; format: PanelFormat; caption: string; formatPlan: Parameters<typeof instagramTextOf>[2]; networks: IdeaNetwork[]; business: Business; noTrends: boolean; planLeader?: boolean; lineage?: { lineage: NonNullable<IdeaEngineMeta["lineage"]>; leaderId: string } }): IdeaEngineMeta | null {
  return ieOf(p, scores, { ...o, instagramText: instagramTextOf(o.format, o.caption, o.formatPlan) }).ie;
}

// ------------------------------------------------------------------ A4: the slot's idea by value among its alternatives

/** One candidate of a slot: the chosen idea (index 0) and its alternatives, with the weighted plan value of each (null = not analysed). */
export type SlotChoice = { values: (number | null)[] };
/**
 * Index of the candidate that wins the slot: the highest 0.4·sell + 0.35·viral + 0.25·trend. The generator's choice (index 0) stays
 * unless an alternative is better by at least `margin` points (a tie or noise never swaps). No value for the chosen idea → no swap.
 */
/** At most this many ideas of one first-phrase type in a plan (Social Assist `select.ts`, MAX_PER_HOOK). */
export const MAX_PER_HOOK = 2;
export function pickByValue(values: readonly (number | null)[], margin = 2.5): number {
  const base = values[0];
  if (base == null) return 0;
  let best = 0, bestV = -Infinity;
  values.forEach((v, i) => { if (i > 0 && v != null && v > bestV) { best = i; bestV = v; } });
  return best > 0 && bestV >= base + margin ? best : 0;
}

/** The slot's draft with alternative `alt` in its place; the old idea goes first among the alternatives. Date, time and format stay. */
export function swapWithAlternative(d: IdeaDraft, altIndex: number, pillarOf: (rubric: string) => IdeaDraft["pillar"] | undefined): IdeaDraft {
  const det = (d.details ?? {}) as Details;
  const alts = (det.alternatives ?? []) as Record<string, unknown>[];
  const alt = alts[altIndex];
  if (!alt || typeof alt.title !== "string") return d;
  const { generator, alternatives: _a, ie: _ie, ...restChosen } = det as Details & { ie?: unknown };
  const asAlt = { title: d.title, hook: d.hook, cta: d.cta, why: d.why, rubric: d.rubric, ...restChosen };
  const { title, hook, cta, why, ...altRest } = alt as Record<string, unknown> & { title: string; hook?: string; cta?: string; why?: string };
  const rubric = typeof altRest.rubric === "string" ? altRest.rubric : d.rubric;
  return {
    ...d, title, hook: hook ?? "", cta: cta ?? "", why: why ?? "", rubric, pillar: pillarOf(rubric) ?? d.pillar,
    details: { ...altRest, generator, alternatives: [asAlt, ...alts.filter((_, i) => i !== altIndex)] },
  };
}

// ------------------------------------------------------------------ enrichment of the chosen ideas (plan run)

// ------------------------------------------------------------------ rewrite of weak ideas (SA plan-two-step, WEAK_BELOW 60)

export const WEAK_BELOW = 60;
export const REWRITE_MAX = 4;
/** Value of one idea on its own raw scores (no plan stretching): the two versions of one idea are compared on it (SA preparedValue). */
export const rawValue = (r: RawScores) => 0.4 * r.sell.raw + 0.35 * r.viral.raw + 0.25 * r.trend.raw;

/** Which ideas get the rewrite pass: under 60 on selling power or shareability, never a leader development; the weakest first, at most 4. */
export function weakForRewrite(items: readonly { key: number; sell: number; viral: number; lineage?: string | null }[], max = REWRITE_MAX): { key: number; weak: ("selling power" | "shareability")[] }[] {
  return items.filter((x) => Math.min(x.sell, x.viral) < WEAK_BELOW && x.lineage !== "leader-rework" && x.lineage !== "leader-similar")
    .sort((a, b) => Math.min(a.sell, a.viral) - Math.min(b.sell, b.viral)).slice(0, Math.max(0, max))
    .map((x) => ({ key: x.key, weak: [...(x.sell < WEAK_BELOW ? ["selling power" as const] : []), ...(x.viral < WEAK_BELOW ? ["shareability" as const] : [])] }));
}

type WorkItem = { d: IdeaDraft; i: number; n: number };
/**
 * One rewrite call for the weak ideas, then the analyst + judge on the rewrites; a rewrite replaces the idea only when its own value is higher.
 * Date, time, format, rubric and alternatives stay. Never throws: a failed pass keeps the originals. Returns how many ideas were replaced.
 */
async function rewriteWeakIdeas(ctx: AnalyseCtx, runId: string, business: Business, work: WorkItem[], scored: Map<number, ScoredItem>): Promise<number> {
  if (process.env.PLAN_REWRITE === "0") return 0;
  const inPlan = work.filter((w) => scored.has(w.n));
  if (!inPlan.length) return 0;
  const finals = finalizePlanScores(inPlan.map((w) => scored.get(w.n)!.raw));
  const weak = weakForRewrite(inPlan.map((w, k) => ({ key: k, sell: finals[k]!.sell, viral: finals[k]!.viral, lineage: ((w.d.details ?? {}) as Details).lineage ?? null })));
  if (!weak.length) return 0;
  try {
    const input: RewriteInput = {
      planRunId: runId, business: business as RewriteInput["business"],
      ideas: weak.map((x, j) => {
        const w = inPlan[x.key]!, det = (w.d.details ?? {}) as Details, card = scored.get(w.n)!.card;
        return { n: j + 1, format: w.d.format as RewriteInput["ideas"][number]["format"], language: det.language === "lv" ? "lv" : "ru", date: w.d.date, title: w.d.title.slice(0, 200), hook: w.d.hook.slice(0, 300),
          hook_type: card.hook.type ?? null, motive: card.motive ?? null, proof: card.proofKind ?? null, cta: w.d.cta.slice(0, 200), caption: String(det.caption_draft ?? "").slice(0, 900), weak: x.weak };
      }),
    };
    const r = await runAgent<RewriteInput, RewriteOutput>("content_idea_rewrite", { type: "plan_run", id: runId }, input, ctx.actor, { business, idempotencyKey: `ie-rewrite:${runId}:${business}`, noManualStep: true });
    if (r.mode !== "ai" || !r.output) return 0;
    const fresh = weak.map((x, j) => ({ x, out: r.output!.ideas.find((o) => o.n === j + 1) })).filter((f): f is { x: typeof weak[number]; out: RewriteOutput["ideas"][number] } => Boolean(f.out));
    if (!fresh.length) return 0;
    const drafts = fresh.map(({ x, out }) => {
      const w = inPlan[x.key]!;
      const det = (w.d.details ?? {}) as Details;
      return { ...w.d, title: out.title.slice(0, 120), hook: out.hook.slice(0, 150), cta: out.cta.slice(0, 80), details: { ...det, angle: out.angle.slice(0, 200), caption_draft: out.caption_draft.slice(0, 900), format_plan: out.format_plan, rewritten: { from: { title: w.d.title, hook: w.d.hook } } } } as IdeaDraft;
    });
    const again = await analyseItems({ ...ctx, key: `${ctx.key}:rewrite` }, drafts.map((d, k) => itemOf(k + 1, d, (d.details ?? {}) as Details, true)));
    let replaced = 0;
    fresh.forEach(({ x }, k) => {
      const p = again.scored.get(k + 1);
      const w = inPlan[x.key]!;
      const old = scored.get(w.n)!;
      if (!p || rawValue(p.raw) <= rawValue(old.raw)) return;
      const slot = work.findIndex((y) => y.n === w.n);
      if (slot < 0) return;
      work[slot] = { ...work[slot]!, d: drafts[k]! };
      scored.set(w.n, { ...p, n: w.n });
      replaced++;
    });
    return replaced;
  } catch (e) {
    console.warn("[plan] rewrite of weak ideas skipped", (e as Error).message);
    return 0;
  }
}

export type EnrichResult = { drafts: IdeaDraft[]; note?: string; analysed: number; judge: "ok" | "unavailable" | "none"; swapped?: number };

const itemOf = (n: number, d: { title: string; hook: string; format: string; rubric: string; cta: string; date: string }, det: Details, texts: boolean): AnalyseItem => ({
  n, title: d.title.slice(0, 200), hook: d.hook.slice(0, 300), format: d.format as AnalyseItem["format"], rubric: d.rubric.slice(0, 60), language: det.language === "lv" ? "lv" : "ru",
  caption: String(det.caption_draft ?? "").slice(0, 900), cta: d.cta.slice(0, 200), date: d.date, ...(texts ? {} : { texts: false }),
});

/**
 * `details.ie` for every AI idea of one business of a run. Rotation placeholders are left alone. Pure functions do the numbers; the
 * two agents only write words and rubric values. A4: the slot's alternatives are analysed too (analysis only, no drafts) and the
 * slot takes the candidate with the highest 0.4·sell + 0.35·viral + 0.25·trend; a winner from the alternatives gets its Facebook /
 * Threads drafts in one more short analyst call. Never throws for a model problem.
 */
export async function enrichPlanIdeas(runId: string, business: Business, drafts: IdeaDraft[], o: { networks: IdeaNetwork[]; actor: Actor; leaders?: PlanLeader[]; now?: Date; pillarOf?: (rubric: string) => IdeaDraft["pillar"] | undefined; alternatives?: boolean }): Promise<EnrichResult> {
  const now = o.now ?? new Date();
  const targets = drafts.map((d, i) => ({ d, i })).filter(({ d }) => !d.placeholder && (d.details as Details | undefined)?.generator);
  if (!targets.length) return { drafts, analysed: 0, judge: "none" };
  const cards = await trendCardsForScoring(business, now);
  const own = await ownInstagramStats(business).catch(() => null);
  const ctx: AnalyseCtx = { ref: { type: "plan_run", id: runId }, key: `${runId}:${business}`, inputId: runId, business, networks: o.networks, actor: o.actor, cards, own };

  // items 1..T: the chosen ideas (with drafts); then the alternatives of each slot (analysis only)
  const items: AnalyseItem[] = targets.map(({ d }, k) => itemOf(k + 1, d, (d.details ?? {}) as Details, true));
  const altOf: { t: number; a: number; n: number }[] = [];
  if (o.alternatives !== false) {
    targets.forEach(({ d }, t) => {
      const alts = (((d.details ?? {}) as Details).alternatives ?? []) as Record<string, unknown>[];
      alts.forEach((alt, a) => {
        if (!alt || typeof alt.title !== "string") return;
        const n = items.length + 1;
        items.push(itemOf(n, { title: alt.title, hook: String(alt.hook ?? ""), format: d.format, rubric: String(alt.rubric ?? d.rubric), cta: String(alt.cta ?? ""), date: d.date }, alt as Details, false));
        altOf.push({ t, a, n });
      });
    });
  }
  const first = await analyseItems(ctx, items);
  if (!first.scored.size) return { drafts, analysed: 0, judge: "none", note: `Анализ идей не получился: ${first.analystNote ?? "нет ответа"}. План без оценок.` };

  // A4: compare every slot's candidates on one scale (the whole pool finalised together)
  const pool = [...first.scored.values()];
  const poolFinal = finalizePlanScores(pool.map((p) => p.raw));
  const valueOfN = new Map(pool.map((p, i) => [p.n, planValue(poolFinal[i])]));
  const pillarOf = o.pillarOf ?? (() => undefined);
  const work = targets.map(({ d, i }, t) => ({ d, i, n: t + 1 }));
  let swapped = 0;
  // SA select.ts rules kept: a leader development stays in; at most MAX_PER_HOOK ideas of one first-phrase type per plan
  const hookOf = (n: number) => first.scored.get(n)?.card.hook.type ?? null;
  const hookCount = new Map<string, number>();
  for (const w of work) { const h = hookOf(w.n); if (h) hookCount.set(h, (hookCount.get(h) ?? 0) + 1); }
  for (let t = 0; t < work.length; t++) {
    const mine = altOf.filter((x) => x.t === t);
    if (!mine.length) continue;
    const ld = ((work[t].d.details ?? {}) as Details).lineage;
    if (ld === "leader-rework" || ld === "leader-similar") continue;
    const own = hookOf(work[t].n);
    const capped = (n: number) => { const h = hookOf(n); return !!h && h !== own && (hookCount.get(h) ?? 0) >= MAX_PER_HOOK; };
    const values = [valueOfN.get(t + 1) ?? null, ...mine.map((x) => (capped(x.n) ? null : valueOfN.get(x.n) ?? null))];
    const win = pickByValue(values);
    if (win === 0) continue;
    const alt = mine[win - 1];
    const prev = values[0]!;
    const nd = swapWithAlternative(work[t].d, alt.a, pillarOf);
    nd.details = { ...nd.details, pickedBy: { formula: "0.4·sell+0.35·viral+0.25·trend", value: Math.round(values[win]!), replaced: Math.round(prev) } };
    const h0 = own, h1 = hookOf(alt.n);
    if (h0) hookCount.set(h0, (hookCount.get(h0) ?? 1) - 1);
    if (h1) hookCount.set(h1, (hookCount.get(h1) ?? 0) + 1);
    work[t] = { ...work[t], d: nd, n: alt.n };
    swapped++;
  }
  // winners from the alternatives: their Facebook / Threads drafts (one short call; without it they keep the Instagram text only)
  const needTexts = work.filter((w) => w.n > targets.length && first.scored.has(w.n));
  if (needTexts.length && o.networks.some((x) => x !== "instagram")) {
    const again = await analyseItems({ ...ctx, key: `${ctx.key}:winners` }, needTexts.map((w, k) => itemOf(k + 1, w.d, (w.d.details ?? {}) as Details, true)));
    needTexts.forEach((w, k) => {
      const p = again.scored.get(k + 1);
      const cur = first.scored.get(w.n)!;
      if (p) first.scored.set(w.n, { ...cur, out: { ...cur.out, facebook: p.out.facebook, threads: p.out.threads, mix: p.out.mix } });
    });
  }

  // SA plan-two-step «REWRITE TASK»: one pass for the chosen ideas still under 60 on selling power or shareability; the better version stays.
  const rewritten = await rewriteWeakIdeas(ctx, runId, business, work, first.scored);

  // Leader development: only for a real unused leader of this business, at most 1 improved + 2 similar.
  const leaders = o.leaders ?? [];
  const lineageLeft = new Map(leaders.map((l, i) => [`L${i + 1}`, { rework: 1, similar: 2, leader: l }]));
  const finalsIn = work.filter((w) => first.scored.has(w.n));
  const finals = finalizePlanScores(finalsIn.map((w) => first.scored.get(w.n)!.raw));
  const values = finals.map(planValue);
  const best = values.length ? values.indexOf(Math.max(...values)) : -1;
  const next = [...drafts];
  for (const w of work) next[w.i] = w.d;
  let dropped = 0, done = 0;
  finalsIn.forEach((w, idx) => {
    const p = first.scored.get(w.n)!;
    const d = w.d;
    const det = (d.details ?? {}) as Details;
    let lineage: { lineage: NonNullable<IdeaEngineMeta["lineage"]>; leaderId: string } | undefined, leader: PlanLeader | undefined;
    const slot = det.leader_ref ? lineageLeft.get(det.leader_ref) : undefined;
    if (slot && (det.lineage === "leader-rework" || det.lineage === "leader-similar")) {
      const key = det.lineage === "leader-rework" ? "rework" : "similar";
      if (slot[key] > 0) { slot[key]--; lineage = { lineage: det.lineage, leaderId: slot.leader.leaderId }; leader = slot.leader; }
    }
    const r = ieOf(p, finals[idx], { family: runId, format: d.format as PanelFormat, instagramText: instagramTextOf(d.format as PanelFormat, String(det.caption_draft ?? ""), det.format_plan), networks: o.networks, business, noTrends: cards.length === 0, planLeader: idx === best, lineage });
    dropped += r.dropped;
    if (!r.ie) return;
    done++;
    const { lineage: _l, leader_ref: _r, ...rest } = det;
    next[w.i] = { ...d, details: { ...rest, ie: r.ie, ...(leader ? { parentIdeaId: leader.ideaId } : {}) } };
  });
  const notes = [
    first.analystNote && done < targets.length ? `Не у всех идей есть анализ: ${first.analystNote}.` : "",
    first.judge === "unavailable" ? "Оценка по правилам: проверяющий ИИ был недоступен." : "",
    swapped ? `Заменено на более сильную запасную идею слота: ${swapped}.` : "",
    rewritten ? `Переписано слабых идей (ниже 60): ${rewritten}.` : "",
    dropped ? `Черновиков Threads не прошли правила: ${dropped}.` : "",
  ].filter(Boolean);
  if (!done) return { drafts, analysed: 0, judge: "none", note: `Анализ идей не получился: ${first.analystNote ?? "нет ответа"}. План без оценок.` };
  return { drafts: next, analysed: done, judge: first.judge, swapped, note: notes.join(" ") || undefined };
}

// ------------------------------------------------------------------ writing (inside finishPlanBusiness' transaction)

type Tx = Parameters<Parameters<typeof withTx>[0]>[0];
const rigaHm = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** Threads week slots already taken in `weekStart` (by the studio's slot rows or earlier plan children): `weekStart|key`. */
export async function takenThreadsSlots(tx: Tx, business: Business, weekStart: string): Promise<{ used: Set<string>; planKeys: number }> {
  const I = schema.contentIdeas;
  const rows = await tx.select({ details: I.details, plannedAt: I.plannedAt }).from(I)
    .where(and(eq(I.business, business), eq(I.source, "threads"), ne(I.status, "dropped"), sql`${I.details}->'threads'->>'weekStart' = ${weekStart}`));
  const used = new Set<string>();
  let planKeys = 0;
  for (const r of rows) {
    const t = ((r.details ?? {}) as { threads?: { slot?: string; planKey?: string } }).threads ?? {};
    if (t.slot) used.add(`${weekStart}|${t.slot}`);
    if (t.planKey) { const n = Number(/^plan-(\d+)$/.exec(t.planKey)?.[1] ?? 0); planKeys = Math.max(planKeys, n); }
    if (r.plannedAt) {
      const date = ymd(r.plannedAt), time = rigaHm(r.plannedAt);
      const s = THREADS_WEEK_FULL.find((x) => x.time === time && weekStartOf(date) === weekStart && (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7 === x.day);
      if (s) used.add(`${weekStart}|${s.key}`);
    }
  }
  return { used, planKeys };
}

/**
 * After a plan idea row is inserted: its `idea_analysis` row, its lineage columns, the leader marked used, and one `content_ideas`
 * row (source `threads`, status `new`) per Threads draft. Children are not part of the plan card: the Threads week studio approves them.
 */
export async function writeIdeaEngineRows(tx: Tx, o: { runId: string | null; business: Business; ideaId: string; pillar: Idea["pillar"]; date: string | null; details: Record<string, unknown>; noThreads?: boolean }): Promise<{ children: string[] }> {
  const ie = parseIdeaEngineMeta(o.details);
  if (!ie) return { children: [] };
  const parentIdeaId = typeof o.details.parentIdeaId === "string" ? o.details.parentIdeaId : null;
  await tx.insert(schema.ideaAnalysis).values({
    ideaId: o.ideaId, business: o.business, policyVersion: ie.policy, card: ie.analysis as never, trend: ie.scores.trend, viral: ie.scores.viral, sell: ie.scores.sell,
    components: { formula: ie.scoreBasis.formula, textVersion: ie.textVersion, basis: ie.scoreBasis } as never, model: ie.scoreBasis.judge === "ok" ? "main+fast" : "main+rules",
  }).onConflictDoNothing();
  if (ie.lineage && parentIdeaId) {
    await tx.update(schema.contentIdeas).set({ lineage: ie.lineage, parentIdeaId }).where(eq(schema.contentIdeas.id, o.ideaId));
    if (ie.leaderId) await tx.update(schema.ideaLeaders).set({ status: "used", usedInIdeaIds: sql`${schema.ideaLeaders.usedInIdeaIds} || ${JSON.stringify([o.ideaId])}::jsonb` }).where(eq(schema.ideaLeaders.id, ie.leaderId));
  }
  // an idea without a day, or one whose Threads text is already in the feed (approved, edited), gets no new Threads row
  const threads = o.noThreads || !o.date ? [] : ie.channels.filter((c): c is ThreadsChannel => c.network === "threads");
  const date = o.date ?? "";
  const children: string[] = [];
  const week = threads.length ? threadsWeekOf(await getSetting("content.threads_week", o.business).catch(() => [])) : [];
  for (const ch of threads) {
    const weekStart = weekStartOf(date);
    const taken = await takenThreadsSlots(tx, o.business, weekStart);
    const slot = threadsSlotFor(date, ch.kind, taken.used, week);
    const planKey = `plan-${taken.planKeys + 1}`;
    const firstLine = ch.text.split("\n").map((x) => x.trim()).find(Boolean) ?? ch.text;
    const [row] = await tx.insert(schema.contentIdeas).values({
      business: o.business, title: firstLine.slice(0, 200), format: "post", pillar: o.pillar, hook: firstLine.slice(0, 600), cta: "",
      plannedAt: parseRigaLocal(`${slot.date}T${slot.time}`), status: "new", source: "threads", planRunId: o.runId, updatedAt: new Date(),
      details: { threads: threadsChildDetails(ch, { weekStart: slot.weekStart, planKey, hook: ie.analysis.hook.text ?? firstLine, ideaId: o.ideaId, ie }) },
    }).returning({ id: schema.contentIdeas.id });
    children.push(row.id);
  }
  return { children };
}

/** For the plan board: reasons in plain words are built on the client from the stored card. */
export { leaderReasons };
