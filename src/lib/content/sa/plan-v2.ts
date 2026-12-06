/**
 * Social Assist `src/server/plan-generation-v2.ts` + `src/lib/content-plan.ts` (the parts the two-step plan uses), copied as is.
 * Adapted only where the panel stores things differently:
 *   - brands are the panel's businesses (`homestory` | `polar`), one business per plan call (brands are never mixed);
 *   - a Threads draft also passes the panel's brand-claim rule (Polar health / pressure, HomeStory «любое пятно»: health-claims.ts);
 *   - the brand's own Instagram stats are keyed by the panel's measure group (feed / reel / story, `measureFormatOf`).
 */
import { z } from 'zod';
import { ideaEngineMeta, normalizeAnalysis, type IdeaChannel, type IdeaEngineMeta } from '../ie/schema';
import { awarenessFromStage, facebookFormats, ideaNetworks, ideaThreadsKinds, instagramFormats, isOneOf, measureFormatOf, mixRoles, IE_POLICY_VERSION, type IdeaNetwork } from '../ie/taxonomy';
import { finalizePlanScores, NO_DATA_CAP, planValue, rawScores, scoreBasisOf, trendFreshness, type RawScores, type Rubric } from '../ie/scores';
import { blendOwnData, ownDataFor, type OwnPostStats } from '../ie/own-data';
import { matchTrendCards, mergeTrendRefs, MAX_TREND_REFS } from '../ie/trend-match';
import type { LeaderBrief } from '../ie/outcomes';
import { threadsRuleProblems } from '../threads-rules';
import { keepPostLines, stripDecorations } from './threads-format';

// ---------------------------------------------------------------------------------------------------------------------
// SA src/lib/content-plan.ts

/** The plan request (SA `contentPlanRequest`): `brand` is the panel business; `weeks` and `ideaCount` keep SA's ranges. */
export const contentPlanRequest = z.object({
  brand: z.string().regex(/^[a-z0-9-]{2,48}$/),
  ideaCount: z.number().int().min(3).max(16),
  weeks: z.number().int().min(1).max(12),
  goal: z.string().trim().min(10).max(1200),
  audienceNotes: z.string().trim().max(2400).default(''),
  language: z.enum(['lv', 'ru', 'en']).default('lv'),
  networks: z.array(z.enum(['instagram', 'facebook', 'threads'])).min(1).max(3).optional(),
  threadsWeek: z.object({ weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).strict().optional(),
});
export type PlanRequest = z.infer<typeof contentPlanRequest>;

export const generatedIdea = z.object({
  brand: z.string().regex(/^[a-z0-9-]{2,48}$/).refine(value => value !== 'all' && value !== 'both'), title: z.string().min(5).max(160), hook: z.string().min(5).max(300),
  audience: z.string().min(5).max(400), emotion: z.string().min(3).max(300), proof: z.string().min(5).max(500),
  category: z.string().min(2).max(160), buyerStage: z.enum(['awareness', 'consideration', 'decision']),
  cta: z.string().min(3).max(300), plannedOffsetDays: z.number().int().min(0).max(120),
});
export const generatedPlan = z.array(generatedIdea).min(1).max(16);
export type GeneratedIdea = z.infer<typeof generatedIdea>;

/** The panel's ideaEngineMeta + SA's `copy` field (who wrote the texts, the blind check's verdict). */
export const ideaEngineMetaSa = ideaEngineMeta;
export type IdeaV2 = GeneratedIdea & { ie: IdeaEngineMeta };
export type IdeaEngineDraft = Omit<IdeaEngineMeta, 'scores' | 'scoreBasis'>;

/** SA validatedPlan: count, brands and dates. */
export function validatedPlan(output: unknown, input: PlanRequest, authorizedBrandSlugs?: string[]) {
  const plan = generatedPlan.parse(output);
  const selected = authorizedBrandSlugs ?? [input.brand];
  if (plan.length !== input.ideaCount || plan.some(idea => !selected.includes(idea.brand) || idea.plannedOffsetDays >= input.weeks * 7) || selected.some(slug => !plan.some(idea => idea.brand === slug))) throw new Error('INVALID_MODEL_OUTPUT');
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------------
// SA src/server/plan-research.ts PlanTrendCard

/** One fresh trend card offered to the plan generator. `strength` is 0–100 before ageing (scores.ts trendCardStrength). */
export type PlanTrendCard = { id: string; brand: string; source: string; title: string; date: string; strength: number; lift?: number; format?: string; note?: string };

// ---------------------------------------------------------------------------------------------------------------------
// SA src/server/plan-generation-v2.ts

export const PLAN_POLICY_V2 = IE_POLICY_VERSION;
export const PLAN_TEXT_VERSION = 3;
export const TREND_CARDS_IN_PROMPT = 24;
export const trendCode = (index: number) => `T${index + 1}`;
export const leaderCode = (index: number) => `L${index + 1}`;

export const requestedNetworks = (input: Pick<PlanRequest, 'networks'>): IdeaNetwork[] => ideaNetworks.filter(network => !input.networks || input.networks.includes(network));

const clip = (value: unknown, max: number): string => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const wordSet = (text: string) => new Set(text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 2));
/** Cheap duplicate check between the drafts of one idea (Jaccard over words). */
export function tooSimilar(a: string, b: string) {
  const left = wordSet(a), right = wordSet(b);
  if (left.size < 4 || right.size < 4) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let shared = 0; for (const word of left) if (right.has(word)) shared++;
  return shared / (left.size + right.size - shared) > 0.85;
}

const topicTagOk = (value: string) => { const t = value.trim(); return t.length >= 1 && t.length <= 50 && !/[.&#]/.test(t); };

/**
 * Keeps only drafts that are valid for their network (Threads drafts pass the Feed's own rules), at most one per network. Never throws.
 * Panel: `business` adds the brand-claim rule to the Threads check.
 */
export function normalizeChannels(raw: unknown, networks: readonly IdeaNetwork[], business?: string | null): IdeaChannel[] {
  const channels: IdeaChannel[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (channels.length >= 3 || !item || typeof item !== 'object') continue;
    const row = item as Record<string, unknown>;
    const network = row.network;
    if (!isOneOf(ideaNetworks, network) || !networks.includes(network) || channels.some(channel => channel.network === network)) continue;
    // THR-FMT: a Threads text keeps its lines (paragraphs, lists); the other networks still collapse every line break.
    const text = network === 'threads' ? keepPostLines(row.text, 1000) : clip(row.text, 1200);
    if (text.length < (network === 'threads' ? 10 : 5) || channels.some(channel => tooSimilar(channel.text, text))) continue;
    if (network === 'instagram') {
      if (isOneOf(instagramFormats, row.format)) channels.push({ network, format: row.format, text });
    } else if (network === 'facebook') {
      if (isOneOf(facebookFormats, row.format)) channels.push({ network, format: row.format, text });
    } else if (isOneOf(ideaThreadsKinds, row.kind)) {
      const kind = row.kind;
      const tag = clip(row.topicTag, 50).replace(/^#+/u, '');
      const options = Array.isArray(row.pollOptions) ? row.pollOptions.map(option => clip(option, 25)).filter(Boolean) : [];
      const pollOptions = kind === 'poll' && options.length >= 2 ? options.slice(0, 4) : null;
      const photoBrief = kind === 'photo' ? clip(row.photoBrief, 300) || null : null;
      if (!topicTagOk(tag)) continue;
      let post = text;
      let problems = threadsRuleProblems({ text: post, kind, pollOptions, photoBrief }, business);
      // Over the byte limit only because of the layout emojis: one try without them before the post is dropped.
      if (problems.length === 1 && problems[0] === 'TOO_LONG') {
        const plain = stripDecorations(post);
        if (plain.length >= 10) { post = plain; problems = threadsRuleProblems({ text: post, kind, pollOptions, photoBrief }, business); }
      }
      if (problems.length) continue;
      channels.push({ network, kind, text: post, topicTag: tag, pollOptions, photoBrief, replyIdea: clip(row.replyIdea, 300) || null });
    }
  }
  return channels;
}

export type DraftIdea = GeneratedIdea & { ie: IdeaEngineDraft };

export type DraftContext = {
  networks: readonly IdeaNetwork[]; trends: readonly PlanTrendCard[]; family: string; textVersion: number;
  codes: Map<string, string>; leaderByRef: Map<string, LeaderBrief>; used: Map<string, { rework: number; similar: number }>;
};
export function draftContext(trends: readonly PlanTrendCard[], networks: readonly IdeaNetwork[], family: string, leaders: readonly LeaderBrief[], textVersion: number = PLAN_TEXT_VERSION): DraftContext {
  // The model cites cards by the short codes of the prompt (T1, T2, …) or by id. Only cards of the idea's own brand count.
  return {
    networks, trends, family, textVersion,
    codes: new Map(trends.slice(0, TREND_CARDS_IN_PROMPT).map((card, index) => [trendCode(index), card.id] as const)),
    leaderByRef: new Map(leaders.map((leader, index) => [leaderCode(index), leader] as const)),
    used: new Map(),
  };
}

/** One validated V1 idea + the model's raw object + its channels -> a draft with a normalised analysis, trend ids and (real) leader lineage. */
export function makeDraft(idea: GeneratedIdea, raw: Record<string, unknown>, channels: IdeaChannel[], context: DraftContext): DraftIdea {
  const knownTrendIds = new Set(context.trends.filter(card => card.brand === idea.brand).map(card => card.id));
  const rawAnalysis = raw.analysis && typeof raw.analysis === 'object' && !Array.isArray(raw.analysis) ? raw.analysis as Record<string, unknown> : raw.analysis;
  const analysisInput = rawAnalysis && typeof rawAnalysis === 'object' && Array.isArray((rawAnalysis as Record<string, unknown>).trendRefs)
    ? { ...(rawAnalysis as Record<string, unknown>), trendRefs: ((rawAnalysis as Record<string, unknown>).trendRefs as unknown[]).map(ref => typeof ref === 'string' ? context.codes.get(ref.trim().toUpperCase()) ?? ref : ref) }
    : rawAnalysis;
  // Leader development: only a real leader of the same brand, at most 1 improved version and 2 similar ideas per leader.
  let lineage: 'leader-rework' | 'leader-similar' | null = null, leaderId: string | null = null;
  const leader = typeof raw.leaderRef === 'string' ? context.leaderByRef.get(raw.leaderRef.trim().toUpperCase()) : undefined;
  if (leader && leader.brand === idea.brand && (raw.lineage === 'leader-rework' || raw.lineage === 'leader-similar')) {
    const count = context.used.get(leader.id) ?? { rework: 0, similar: 0 };
    if (raw.lineage === 'leader-rework' ? count.rework < 1 : count.similar < 2) {
      if (raw.lineage === 'leader-rework') count.rework++; else count.similar++;
      context.used.set(leader.id, count); lineage = raw.lineage; leaderId = leader.id;
    }
  }
  return {
    ...idea,
    ie: {
      policy: PLAN_POLICY_V2, textVersion: context.textVersion, family: context.family, mix: isOneOf(mixRoles, raw.mix) ? raw.mix : null, channels,
      analysis: normalizeAnalysis(analysisInput, { fallbackAwareness: awarenessFromStage[idea.buyerStage], knownTrendIds }),
      ...(lineage && leaderId ? { lineage, leaderId } : {}),
    } as IdeaEngineDraft,
  };
}

export type PreparedScore = { refs: string[]; modelRefs: string[]; cards: PlanTrendCard[]; raw: RawScores; own: ReturnType<typeof ownDataFor>; noTrends: boolean };

/** The trend window of «нет трендов за 14 дн.»: a brand with no card of the last 14 days has no trend basis at all. */
export const TREND_WINDOW_DAYS = 14;
const hasRecentTrend = (trends: readonly PlanTrendCard[], brand: string, now: Date) => trends.some(card => {
  if (card.brand !== brand) return false;
  const time = Date.parse(card.date);
  return !Number.isFinite(time) || now.getTime() - time <= TREND_WINDOW_DAYS * 86_400_000;
});

/** Raw (unfinalised) scores of every draft: trend matching, own-data blending. Also used to rank the candidate pool before any text exists. */
export function prepareScoresV2(drafts: readonly DraftIdea[], rubrics: readonly (Rubric | null)[], trends: readonly PlanTrendCard[], now = new Date(), options: { own?: ReadonlyMap<string, OwnPostStats> } = {}): PreparedScore[] {
  const byId = new Map(trends.map(card => [`${card.brand}\u0000${card.id}`, card] as const));
  const lookup = (brand: string, id: string) => byId.get(`${brand}\u0000${id}`);
  return drafts.map((draft, index) => {
    const modelRefs = draft.ie.analysis.trendRefs.filter(id => lookup(draft.brand, id));
    const matches = matchTrendCards({
      brand: draft.brand, title: draft.title, hook: draft.hook, category: draft.category, topicClass: draft.ie.analysis.topicClass,
      extra: [draft.ie.analysis.hook.text ?? '', ...draft.ie.channels.map(channel => channel.text.slice(0, 200))],
    }, trends);
    const refs = mergeTrendRefs(modelRefs, matches, MAX_TREND_REFS);
    const cards = refs.map(id => lookup(draft.brand, id)).filter((card): card is PlanTrendCard => Boolean(card));
    const strengths = cards.map(card => card.strength * trendFreshness(card.date, now));
    const format = draft.ie.channels.find(channel => channel.network === 'instagram')?.format ?? null;
    // Panel: the own stats are grouped by measure group (feed / reel / story), not by the Instagram format.
    const own = ownDataFor(options.own?.get(draft.brand), format ? measureFormatOf('instagram', format) : null);
    const raw = rawScores(draft.ie.analysis, rubrics[index] ?? null, strengths);
    const blended = own ? { ...raw, viral: blendOwnData(raw.viral, own.viral, own.nOwn), sell: blendOwnData(raw.sell, own.sell, own.nOwn) } : raw;
    return { refs, modelRefs, cards, raw: blended, own, noTrends: !hasRecentTrend(trends, draft.brand, now) };
  });
}

/** The pool-ranking value of a prepared score: the same weights as the plan, on the capped (no-data) raw numbers. */
export function preparedValue(item: PreparedScore) {
  const capped = (key: 'trend' | 'viral' | 'sell') => item.raw[key].hasData ? Math.min(100, item.raw[key].raw) : Math.min(NO_DATA_CAP, item.raw[key].raw);
  return 0.4 * capped('sell') + 0.35 * capped('viral') + 0.25 * capped('trend');
}

export function finishScoresV2(drafts: readonly DraftIdea[], prepared: readonly PreparedScore[], rubrics: readonly (Rubric | null)[]): IdeaV2[] {
  const finals = finalizePlanScores(prepared.map(item => item.raw));
  // The best idea of the plan (weighted score, first on a tie) carries the «Лидер плана» badge.
  let leader = -1, best = -1;
  finals.forEach((scores, index) => { const value = planValue(scores); if (value > best) { best = value; leader = index; } });
  return drafts.map((draft, index) => {
    const rubric = rubrics[index] ?? null;
    const { raw, cards, refs, modelRefs, own, noTrends } = prepared[index];
    return {
      ...draft,
      ie: {
        ...draft.ie, analysis: { ...draft.ie.analysis, trendRefs: refs }, scores: finals[index], ...(index === leader && drafts.length > 1 ? { planLeader: true } : {}),
        scoreBasis: scoreBasisOf(raw, {
          judge: rubric ? 'ok' : 'unavailable', rubric, nOwn: own?.nOwn ?? 0, own: own ? { format: own.format, lift: Math.round((own.lift ?? 1) * 100) / 100 } : undefined, noTrends,
          trends: cards.map(card => ({ id: card.id, title: card.title, source: card.source, via: modelRefs.includes(card.id) ? 'model' as const : 'keywords' as const })),
        }),
      } as IdeaEngineMeta,
    };
  });
}

export function enrichPlanV2(drafts: readonly DraftIdea[], rubrics: readonly (Rubric | null)[], trends: readonly PlanTrendCard[], now = new Date(), options: { own?: ReadonlyMap<string, OwnPostStats> } = {}): IdeaV2[] {
  return finishScoresV2(drafts, prepareScoresV2(drafts, rubrics, trends, now, options), rubrics);
}

/** Full check of a finished V2 plan: shape, count, brands, dates, networks. */
export function validatedPlanV2(output: readonly IdeaV2[], input: PlanRequest, authorizedBrandSlugs?: string[]): IdeaV2[] {
  const plan = output.map(idea => ({ ...generatedIdea.parse(idea), ie: ideaEngineMeta.parse(idea.ie) }));
  validatedPlan(plan, input, authorizedBrandSlugs); // same count/brand/date rules as policy 1; result unused so `ie` is kept
  const networks = requestedNetworks(input);
  if (plan.some(idea => idea.ie.channels.some(channel => !networks.includes(channel.network)))) throw new Error('INVALID_MODEL_OUTPUT');
  // A Threads week is a list of single posts: exactly one Threads draft per idea.
  if (input.threadsWeek && plan.some(idea => idea.ie.channels.length !== 1 || idea.ie.channels[0].network !== 'threads')) throw new Error('INVALID_MODEL_OUTPUT');
  return plan;
}
