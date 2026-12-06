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
import type { AnalystInput, AnalystOutput, JudgeInput, JudgeOutput, LeaderFact } from "./idea-engine-agents";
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

// ------------------------------------------------------------------ enrichment of the chosen ideas

const ANALYST_CHUNK = 8;
const JUDGE_CHUNK = 12;
type Details = Record<string, unknown> & { generator?: string; caption_draft?: string; language?: string; format_plan?: Parameters<typeof instagramTextOf>[2]; lineage?: string; leader_ref?: string };

export type EnrichResult = { drafts: IdeaDraft[]; note?: string; analysed: number; judge: "ok" | "unavailable" | "none" };

/**
 * `details.ie` for every AI idea of one business of a run. Rotation placeholders are left alone. Pure functions do the numbers; the
 * two agents only write words and rubric values. Never throws for a model problem.
 */
export async function enrichPlanIdeas(runId: string, business: Business, drafts: IdeaDraft[], o: { networks: IdeaNetwork[]; actor: Actor; leaders?: PlanLeader[]; now?: Date }): Promise<EnrichResult> {
  const now = o.now ?? new Date();
  const targets = drafts.map((d, i) => ({ d, i })).filter(({ d }) => !d.placeholder && (d.details as Details | undefined)?.generator);
  if (!targets.length) return { drafts, analysed: 0, judge: "none" };
  const cards = await planTrendCards(business, now).catch(() => [] as PlanTrendCard[]);
  const own = await ownInstagramStats(business).catch(() => null);
  const byCode = new Map(cards.map((c) => [c.code, c]));
  const items: AnalystInput["ideas"] = targets.map(({ d }, k) => {
    const det = (d.details ?? {}) as Details;
    return { n: k + 1, title: d.title.slice(0, 200), hook: d.hook.slice(0, 300), format: d.format, rubric: d.rubric.slice(0, 60), language: det.language === "lv" ? "lv" : "ru", caption: String(det.caption_draft ?? "").slice(0, 900), cta: d.cta.slice(0, 200), date: d.date };
  });

  const analysed = new Map<number, AnalystOutput["ideas"][number]>();
  let analystNote: string | undefined;
  for (let c = 0; c * ANALYST_CHUNK < items.length; c++) {
    const part = items.slice(c * ANALYST_CHUNK, (c + 1) * ANALYST_CHUNK);
    const input: AnalystInput = { planRunId: runId, business: business as AnalystInput["business"], chunk: c, networks: o.networks, ideas: part, trends: cards.map((t) => ({ code: t.code, title: t.title, source: t.source })) };
    try {
      const r = await runAgent<AnalystInput, AnalystOutput>("content_idea_analyst", { type: "plan_run", id: runId }, input, o.actor, { business, idempotencyKey: `ie-analyst:${runId}:${business}:${c}`, noManualStep: true });
      if (r.mode === "ai" && r.output) { for (const x of r.output.ideas) if (part.some((p) => p.n === x.n)) analysed.set(x.n, x); }
      else analystNote = r.reasonText ?? "ИИ не разобрал идеи";
    } catch (e) { analystNote = (e as Error).message.slice(0, 120); }
  }
  if (!analysed.size) return { drafts, analysed: 0, judge: "none", note: `Анализ идей не получился: ${analystNote ?? "нет ответа"}. План без оценок.` };

  const rubrics = new Map<number, ScoreRubric>();
  let judge: "ok" | "unavailable" = "ok";
  const judged = items.filter((i) => analysed.has(i.n));
  for (let c = 0; c * JUDGE_CHUNK < judged.length; c++) {
    const part = judged.slice(c * JUDGE_CHUNK, (c + 1) * JUDGE_CHUNK);
    const input: JudgeInput = { planRunId: runId, business: business as JudgeInput["business"], chunk: c, items: part.map((i) => ({ n: i.n, format: i.format, title: i.title, first_phrase: i.hook, cta: i.cta, text: i.caption.slice(0, 500) })) };
    try {
      const r = await runAgent<JudgeInput, JudgeOutput>("content_idea_judge", { type: "plan_run", id: runId }, input, o.actor, { business, idempotencyKey: `ie-judge:${runId}:${business}:${c}`, noManualStep: true });
      if (r.mode === "ai" && r.output) for (const x of r.output.scores) { const { n, ...rest } = x; rubrics.set(n, rest); }
      else judge = "unavailable";
    } catch { judge = "unavailable"; }
  }

  // Leader development: only for a real unused leader of this business, at most 1 improved + 2 similar.
  const leaders = o.leaders ?? [];
  const lineageLeft = new Map(leaders.map((l, i) => [`L${i + 1}`, { rework: 1, similar: 2, leader: l }]));
  type Prepared = { k: number; card: AnalysisCard; raw: RawScores; trends: IdeaEngineMeta["scoreBasis"]["trends"]; nOwn: number; ownLift: { format: string; lift: number } | undefined; rubric: ScoreRubric | null; out: AnalystOutput["ideas"][number] };
  const prepared: Prepared[] = [];
  for (const item of items) {
    const out = analysed.get(item.n);
    if (!out) continue;
    const { d } = targets[item.n - 1];
    const card0 = normalizeAnalysis(out.analysis, { knownTrendIds: new Set(byCode.keys()) });
    // Polar never aims at anxiety or anger (pressure, experts 06.12 П-1 §4)
    const card = emotionAllowed(business, card0.emotionKind) ? card0 : { ...card0, emotionKind: null };
    const modelIds = card.trendRefs.map((code) => byCode.get(code)!.id);
    const matches = matchTrendCards({ brand: business, title: d.title, hook: d.hook, category: d.rubric, topicClass: card.topicClass, extra: [item.caption.slice(0, 300)] }, cards.map((c): MatchCard => ({ id: c.id, brand: c.business, title: c.title, note: c.note, strength: c.strength })));
    const refs = mergeTrendRefs(modelIds, matches);
    const used = refs.map((id) => cards.find((c) => c.id === id)!).filter(Boolean);
    card.trendRefs = refs;
    const rubric = rubrics.get(item.n) ?? null;
    let raw = rawScores(card, rubric, used.map((c) => c.strength));
    const ownData = ownDataFor(own, measureFormatOf("instagram", d.format));
    if (ownData) raw = { ...raw, viral: blendOwnData(raw.viral, ownData.viral, ownData.nOwn), sell: blendOwnData(raw.sell, ownData.sell, ownData.nOwn) };
    prepared.push({
      k: item.n, card, raw, rubric, out, nOwn: ownData?.nOwn ?? 0, ownLift: ownData?.lift != null ? { format: ownData.format, lift: Math.round(ownData.lift * 10) / 10 } : undefined,
      trends: used.map((c) => ({ id: c.id, title: c.title.slice(0, 120), source: c.source.slice(0, 24), via: modelIds.includes(c.id) ? "model" as const : "keywords" as const })),
    });
  }
  const finals = finalizePlanScores(prepared.map((p) => p.raw));
  const values = finals.map(planValue);
  const best = values.length ? values.indexOf(Math.max(...values)) : -1;
  const next = [...drafts];
  let dropped = 0, done = 0;
  prepared.forEach((p, idx) => {
    const { d, i } = targets[p.k - 1];
    const det = (d.details ?? {}) as Details;
    const { channels, dropped: lost } = buildChannels({ format: d.format as PanelFormat, instagramText: instagramTextOf(d.format as PanelFormat, String(det.caption_draft ?? ""), det.format_plan), facebook: p.out.facebook, threads: p.out.threads, networks: o.networks, business });
    dropped += lost.length;
    let lineage: IdeaEngineMeta["lineage"], leader: PlanLeader | undefined;
    const slot = det.leader_ref ? lineageLeft.get(det.leader_ref) : undefined;
    if (slot && (det.lineage === "leader-rework" || det.lineage === "leader-similar")) {
      const key = det.lineage === "leader-rework" ? "rework" : "similar";
      if (slot[key] > 0) { slot[key]--; lineage = det.lineage; leader = slot.leader; }
    }
    const ie = {
      policy: IE_POLICY_VERSION, textVersion: IE_TEXT_VERSION, family: runId, mix: lineage ? "pattern" as const : p.out.mix,
      ...(lineage && leader ? { lineage, leaderId: leader.leaderId } : {}), ...(idx === best ? { planLeader: true } : {}),
      channels, analysis: p.card, scores: finals[idx],
      scoreBasis: scoreBasisOf(p.raw, { judge: p.rubric ? "ok" : "unavailable", rubric: p.rubric, trends: p.trends, nOwn: p.nOwn, own: p.ownLift, noTrends: cards.length === 0 }),
    };
    const parsed = ideaEngineMeta.safeParse(ie);
    if (!parsed.success) return;
    done++;
    const { lineage: _l, leader_ref: _r, ...rest } = det;
    next[i] = { ...d, details: { ...rest, ie: parsed.data, ...(leader ? { parentIdeaId: leader.ideaId } : {}) } };
  });
  const notes = [
    analystNote && done < targets.length ? `Не у всех идей есть анализ: ${analystNote}.` : "",
    judge === "unavailable" ? "Оценка по правилам: проверяющий ИИ был недоступен." : "",
    dropped ? `Черновиков Threads не прошли правила: ${dropped}.` : "",
  ].filter(Boolean);
  return { drafts: next, analysed: done, judge, note: notes.join(" ") || undefined };
}

// ------------------------------------------------------------------ writing (inside finishPlanBusiness' transaction)

type Tx = Parameters<Parameters<typeof withTx>[0]>[0];
const rigaHm = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

/** Threads week slots already taken in `weekStart` (by the studio's slot rows or earlier plan children): `weekStart|key`. */
async function takenThreadsSlots(tx: Tx, business: Business, weekStart: string): Promise<{ used: Set<string>; planKeys: number }> {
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
export async function writeIdeaEngineRows(tx: Tx, o: { runId: string; business: Business; ideaId: string; pillar: Idea["pillar"]; date: string; details: Record<string, unknown> }): Promise<{ children: string[] }> {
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
  const threads = ie.channels.filter((c): c is ThreadsChannel => c.network === "threads");
  const children: string[] = [];
  const week = threads.length ? threadsWeekOf(await getSetting("content.threads_week", o.business).catch(() => [])) : [];
  for (const ch of threads) {
    const weekStart = weekStartOf(o.date);
    const taken = await takenThreadsSlots(tx, o.business, weekStart);
    const slot = threadsSlotFor(o.date, ch.kind, taken.used, week);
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
