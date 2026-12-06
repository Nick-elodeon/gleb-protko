import type { IdeaChannel } from '../ie/schema';
import { facebookFormats, ideaNetworks, ideaThreadsKinds, instagramFormats, isOneOf, type IdeaNetwork } from '../ie/taxonomy';
import type { Rubric } from '../ie/scores';
import type { OwnPostStats } from '../ie/own-data';
import type { LeaderBrief } from '../ie/outcomes';
import { mondayOf as mondayOfDate, type ThreadsSlot } from '../threads-rules';
import { selectIdeas } from './select';
import { judgeIdeas, type JudgeItem } from './idea-judge';
import {
  draftContext, finishScoresV2, generatedIdea, makeDraft, normalizeChannels, prepareScoresV2, preparedValue, requestedNetworks, validatedPlanV2,
  type DraftContext, type DraftIdea, type IdeaV2, type PlanRequest, type PlanTrendCard,
} from './plan-v2';
import { copywriterJsonSchema, strategistJsonSchema } from './schema';
import {
  copywriterPrompt, instagramOfSlot, PLAN_TEXT_VERSION_THREADS_WEEK, PLAN_TEXT_VERSION_THREADS_WEEK_FMT, PLAN_TEXT_VERSION_V4, PLAN_TEXT_VERSION_V4_FMT,
  threadsFormatOn, poolSize, rewritePrompt, strategistPrompt, systemText, type CopyItem, type PanelSlotsSpec, type PlanBrandSnapshot, type ThreadsWeekSpec,
} from './prompts';
import { pairItem, pairJudgeSystem, pairPrompt, parsePairs, type PairVerdict } from './copy-judge';
import { isBudgetStop, saCall, type SaCall } from './call';

/** SA `mondayOf` of threads-plan works on a Date; the panel's takes one too. */
const mondayOf = (date: Date) => mondayOfDate(date);

type Json = Record<string, unknown>;

/**
 * Two-step plan (text version 4, IE2.5; DECISIONS-IE-SCORES.md council 2):
 *   strategist (Sonnet) -> ~1.5x short ideas -> code + Haiku judge score all -> select by 0.4 sell + 0.35 viral + 0.25 trend with diversity
 *   -> one rewrite pass for the selected ideas still under 60 -> copywriter (Haiku) writes the channel texts of the selected ideas only
 *   -> shadow check: Sonnet writes the same texts, the judge compares pairs blind and the better texts of each pair are used.
 * Every call is streamed, has its own max_tokens and is metered in AiSpendEvent. A truncated or invalid answer never breaks the plan by itself:
 * the complete ideas are salvaged and only the missing ones are asked for once more.
 */
export class PlanPipelineError extends Error { constructor(public code: 'INVALID_MODEL_OUTPUT') { super(code); this.name = 'PlanPipelineError'; } }

export type TwoStepContext = {
  /** Panel: the gateway call context (business, the plan run as the entity, who started it). */
  call: Pick<SaCall, 'business' | 'entity' | 'createdBy'>;
  input: PlanRequest; snapshots: PlanBrandSnapshot[]; brands: string[];
  research: string; trends: PlanTrendCard[]; leaders: LeaderBrief[]; own: ReadonlyMap<string, OwnPostStats>;
  env?: NodeJS.ProcessEnv; now?: Date; random?: () => number; family?: string;
  /** Z1 «Лента Threads»: one week of Threads posts of one brand. `slots` are the free slots of that week (the posts are placed into them). Text version 6. */
  threadsWeek?: ThreadsWeekSpec;
  /** Panel: the free slots of the brand's grid; the selected ideas are put into them (like a Threads week) before the texts are written. */
  slots?: PanelSlotsSpec;
};
export type TwoStepSummary = {
  pool: number; selected: number; rewritten: number; copyModel: string; shadow: { pairs: number; writerLost: number; fallback: boolean } | null;
  costMicros: { strategist: number; copy: number; shadow: number; judge: number; rewrite: number; total: number };
};

// ---------------------------------------------------------------------------------------------------------------------
// Settings (all from env, all with safe defaults)

/** Panel: the tiers of the gateway are the models (fast = ANTHROPIC_MODEL_FAST, main = ANTHROPIC_MODEL); the names are kept for the record. */
export const copyModel = (env: NodeJS.ProcessEnv = process.env) => env.PLAN_COPY_MODEL || env.ANTHROPIC_MODEL_FAST || 'claude-haiku-5-5';
export const strategistModel = (env: NodeJS.ProcessEnv = process.env) => env.ANTHROPIC_MODEL || 'claude-sonnet-5-5';
export const judgeModel = (env: NodeJS.ProcessEnv = process.env) => env.ANTHROPIC_JUDGE_MODEL || env.ANTHROPIC_MODEL_FAST || 'claude-haiku-5-5';
const tierOf = (model: string): 'fast' | 'main' => /haiku/i.test(model) ? 'fast' : 'main';
/** PLAN_COPY_SHADOW=0 turns the Haiku-vs-Sonnet check off; anything else (including unset) leaves it on. */
export const shadowEnabled = (env: NodeJS.ProcessEnv = process.env) => env.PLAN_COPY_SHADOW !== '0';
export const shadowModel = (env: NodeJS.ProcessEnv = process.env) => env.PLAN_COPY_SHADOW_MODEL || strategistModel(env);
export const twoStepEnabled = (env: NodeJS.ProcessEnv = process.env) => env.PLAN_TWO_STEP !== '0';
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const effortOf = (value: string | undefined, fallback: string) => value && EFFORTS.has(value) ? value : fallback;

export const WEAK_BELOW = 60;
/** Output ceilings with headroom (adaptive thinking also counts against max_tokens). */
export const maxTokens = {
  strategist: (count: number) => Math.min(48_000, 8_000 + count * 1_100),
  copy: (count: number) => Math.min(40_000, 6_000 + count * 2_200),
  rewrite: (count: number) => Math.min(24_000, 4_000 + count * 1_200),
  pairs: 3_000,
};

// ---------------------------------------------------------------------------------------------------------------------
// Pure helpers (exported for tests)

/** Every complete idea object of the `ideas` array of a (possibly truncated or broken) answer. Bad objects are skipped, never thrown. */
export function salvageIdeas(text: string): Json[] {
  try {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? (parsed as { ideas?: unknown }).ideas : undefined;
    if (Array.isArray(list)) return list.filter((item): item is Json => !!item && typeof item === 'object' && !Array.isArray(item));
  } catch { /* fall through to the scan */ }
  const key = text.indexOf('"ideas"');
  const open = text.indexOf('[', key >= 0 ? key : 0);
  if (open < 0) return [];
  const result: Json[] = [];
  let depth = 0, begin = -1, inString = false, escaped = false;
  for (let i = open + 1; i < text.length; i++) {
    const char = text[i];
    if (inString) { if (escaped) escaped = false; else if (char === '\\') escaped = true; else if (char === '"') inString = false; continue; }
    if (char === '"') inString = true;
    else if (char === '{') { if (depth === 0) begin = i; depth++; }
    else if (char === '}') {
      depth--;
      if (depth === 0 && begin >= 0) {
        try { const item = JSON.parse(text.slice(begin, i + 1)); if (item && typeof item === 'object' && !Array.isArray(item)) result.push(item as Json); } catch { /* skip */ }
        begin = -1;
      }
      if (depth < 0) break;
    } else if (char === ']' && depth === 0) break;
  }
  return result;
}

const clip = (value: unknown, max: number) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** The targets the strategist named, as placeholder drafts for scoring (the hook stands in for the text; real texts come from the copywriter). */
export function targetChannels(raw: unknown, networks: readonly IdeaNetwork[], hook: string): IdeaChannel[] {
  const channels: IdeaChannel[] = [];
  const text = hook.slice(0, 1200);
  for (const item of Array.isArray(raw) ? raw : []) {
    if (channels.length >= 3 || !item || typeof item !== 'object') continue;
    const row = item as Json;
    if (!isOneOf(ideaNetworks, row.network) || !networks.includes(row.network) || channels.some(channel => channel.network === row.network)) continue;
    if (row.network === 'instagram' && isOneOf(instagramFormats, row.format)) channels.push({ network: 'instagram', format: row.format, text });
    else if (row.network === 'facebook' && isOneOf(facebookFormats, row.format)) channels.push({ network: 'facebook', format: row.format, text });
    else if (row.network === 'threads' && isOneOf(ideaThreadsKinds, row.kind)) channels.push({ network: 'threads', kind: row.kind, text, topicTag: 'x', pollOptions: null, photoBrief: null, replyIdea: null });
  }
  if (channels.length) return channels;
  // Threads only (a Threads week): the placeholder is a Threads question, never a draft for a network that was not asked for.
  if (!networks.includes('instagram') && !networks.includes('facebook') && networks.includes('threads')) return [{ network: 'threads', kind: 'question', text, topicTag: 'x', pollOptions: null, photoBrief: null, replyIdea: null }];
  return [{ network: networks.includes('instagram') ? 'instagram' : 'facebook', format: networks.includes('instagram') ? 'carousel' : 'post', text } as IdeaChannel];
}

const slotCost = (slot: ThreadsSlot, kind: string, day: number) => (slot.kind === kind ? 0 : 100) + Math.abs(slot.day - day) * 2 + (slot.day < day ? 1 : 0);

/**
 * Z1: puts every selected idea of a Threads week into its own free slot. All (idea, slot) pairs are ranked together: the same kind first,
 * then the nearest weekday, so one idea cannot take the slot another fits better. The idea then takes the slot's kind and weekday, so the
 * copywriter writes the post that slot needs. Ideas beyond the number of slots (the caller prevents it) stay as they are.
 */
export function assignThreadsSlots(drafts: readonly DraftIdea[], slots: readonly ThreadsSlot[]): (DraftIdea & { slotIndex?: number })[] {
  const pairs: { draft: number; slot: number; cost: number }[] = [];
  drafts.forEach((draft, d) => {
    const kind = draft.ie.channels.find(channel => channel.network === 'threads')?.kind ?? 'question';
    slots.forEach((slot, s) => pairs.push({ draft: d, slot: s, cost: slotCost(slot, kind, draft.plannedOffsetDays) }));
  });
  pairs.sort((a, b) => a.cost - b.cost || a.draft - b.draft || a.slot - b.slot);
  const chosen = new Map<number, number>(), taken = new Set<number>();
  for (const pair of pairs) {
    if (chosen.has(pair.draft) || taken.has(pair.slot)) continue;
    chosen.set(pair.draft, pair.slot); taken.add(pair.slot);
  }
  return drafts.map((draft, d) => {
    const slot = chosen.has(d) ? slots[chosen.get(d)!] : null;
    const channel = draft.ie.channels.find(item => item.network === 'threads');
    if (!slot || !channel || channel.network !== 'threads') return draft;
    // panel: `slotIndex` says which slot of the week the post took (two slots may share a day and a kind)
    return { ...draft, plannedOffsetDays: slot.day, slotIndex: chosen.get(d), ie: { ...draft.ie, channels: [{ ...channel, kind: slot.kind, pollOptions: null, photoBrief: null }] } };
  });
}

/**
 * Panel adaptation of `assignThreadsSlots` for the brand's grid: all (idea, slot) pairs are ranked together, the same Instagram format first,
 * then the nearest day, so one idea cannot take the slot another fits better. The idea then takes the slot's day and its Instagram target
 * takes the slot's format (the copywriter writes the post that slot needs). `slotIndex` says which slot (the caller reads its date and time).
 */
export function assignPanelSlots(drafts: readonly DraftIdea[], spec: PanelSlotsSpec): (DraftIdea & { slotIndex?: number })[] {
  const pairs: { draft: number; slot: number; cost: number }[] = [];
  drafts.forEach((draft, d) => {
    const format = draft.ie.channels.find(channel => channel.network === 'instagram')?.format ?? null;
    spec.slots.forEach((slot, s) => pairs.push({ draft: d, slot: s, cost: (format === instagramOfSlot(slot.format) ? 0 : 100) + Math.abs(slot.day - draft.plannedOffsetDays) * 2 + (slot.day < draft.plannedOffsetDays ? 1 : 0) }));
  });
  pairs.sort((a, b) => a.cost - b.cost || a.draft - b.draft || a.slot - b.slot);
  const chosen = new Map<number, number>(), taken = new Set<number>();
  for (const pair of pairs) {
    if (chosen.has(pair.draft) || taken.has(pair.slot)) continue;
    chosen.set(pair.draft, pair.slot); taken.add(pair.slot);
  }
  return drafts.map((draft, d) => {
    if (!chosen.has(d)) return draft;
    const index = chosen.get(d)!, slot = spec.slots[index]!;
    const format = instagramOfSlot(slot.format);
    const others = draft.ie.channels.filter(channel => channel.network !== 'instagram');
    const instagram: IdeaChannel = { network: 'instagram', format, text: draft.ie.channels.find(channel => channel.network === 'instagram')?.text ?? draft.hook.slice(0, 1200) };
    return { ...draft, plannedOffsetDays: slot.day, slotIndex: index, ie: { ...draft.ie, channels: [instagram, ...others].slice(0, 3) } };
  });
}

const COVERAGE_KINDS = ['question', 'tip', 'opinion', 'story', 'light'] as const;

/**
 * THR-PLAN-W2: the strategist reads «about half of the ideas get a Threads target» over the whole pool and may put them all into the first
 * week. Every calendar week of the plan (per brand) must carry its own share, so weeks that fall short get a Threads target on their
 * ideas without one (plain-text kinds only; the copywriter then writes the post). The prompt text is not touched.
 */
export function ensureThreadsCoverage(drafts: readonly DraftIdea[], networks: readonly IdeaNetwork[], now: Date): DraftIdea[] {
  if (!networks.includes('threads')) return [...drafts];
  const weeks = new Map<string, number[]>();
  drafts.forEach((draft, index) => {
    const key = `${draft.brand}|${mondayOf(new Date(now.getTime() + draft.plannedOffsetDays * 86_400_000))}`;
    weeks.set(key, [...(weeks.get(key) ?? []), index]);
  });
  const result = [...drafts];
  let rotation = 0;
  for (const indexes of weeks.values()) {
    const has = (index: number) => result[index].ie.channels.some(channel => channel.network === 'threads');
    let need = Math.ceil(indexes.length / 2) - indexes.filter(has).length;
    if (need <= 0) continue;
    // fewest channels first, then the earlier day: spreads the posts over the week
    const candidates = indexes.filter(index => !has(index) && result[index].ie.channels.length < 3)
      .sort((a, b) => result[a].ie.channels.length - result[b].ie.channels.length || result[a].plannedOffsetDays - result[b].plannedOffsetDays);
    for (const index of candidates) {
      if (need-- <= 0) break;
      const draft = result[index];
      const kind = COVERAGE_KINDS[rotation++ % COVERAGE_KINDS.length];
      result[index] = { ...draft, ie: { ...draft.ie, channels: [...draft.ie.channels, { network: 'threads', kind, text: draft.hook.slice(0, 1200), topicTag: 'x', pollOptions: null, photoBrief: null, replyIdea: null }] } };
    }
  }
  return result;
}

/** Candidate drafts from the strategist's raw ideas. Invalid ideas (unknown brand, too-short fields, duplicate title) are dropped; dates are clamped. */
export function candidateDrafts(rawIdeas: readonly Json[], input: PlanRequest, brands: readonly string[], context: DraftContext, taken: ReadonlySet<string> = new Set()): DraftIdea[] {
  const seen = new Set(taken);
  const result: DraftIdea[] = [];
  const maxDay = input.weeks * 7 - 1;
  for (const raw of rawIdeas) {
    const day = typeof raw.plannedOffsetDays === 'number' && Number.isFinite(raw.plannedOffsetDays) ? Math.min(maxDay, Math.max(0, Math.round(raw.plannedOffsetDays))) : 0;
    const stage = raw.buyerStage === 'awareness' || raw.buyerStage === 'consideration' || raw.buyerStage === 'decision' ? raw.buyerStage : 'consideration';
    const parsed = generatedIdea.safeParse({
      brand: clip(raw.brand, 48), title: clip(raw.title, 160), hook: clip(raw.hook, 300), audience: clip(raw.audience, 400), emotion: clip(raw.emotion, 300),
      proof: clip(raw.proof, 500), category: clip(raw.category, 160), buyerStage: stage, cta: clip(raw.cta, 300), plannedOffsetDays: day,
    });
    if (!parsed.success || !brands.includes(parsed.data.brand)) continue;
    const titleKey = parsed.data.title.toLowerCase();
    if (seen.has(titleKey)) continue;
    seen.add(titleKey);
    result.push(makeDraft(parsed.data, raw, targetChannels(raw.targets, context.networks, parsed.data.hook), context));
  }
  return result;
}

export const targetsOf = (draft: DraftIdea): IdeaNetwork[] => draft.ie.channels.map(channel => channel.network);

// ---------------------------------------------------------------------------------------------------------------------
// Metered provider calls

type Tally = { strategist: number; copy: number; shadow: number; judge: number; rewrite: number };
type Call = { feature: 'plan' | 'plan-copy' | 'idea-analysis'; tag: keyof Tally; model: string; estimate: number; body: Json; timeoutMs: number };

/** Panel: which existing plan agent of the gateway a call belongs to (its «ИИ и бюджет» switch and limit apply). */
const AGENT_OF: Record<keyof Tally, string> = { strategist: 'content_idea_generator_ie', rewrite: 'content_idea_rewrite', copy: 'content_idea_analyst', shadow: 'content_idea_analyst', judge: 'content_idea_judge' };

class Runner {
  tally: Tally = { strategist: 0, copy: 0, shadow: 0, judge: 0, rewrite: 0 };
  constructor(private ctx: TwoStepContext) {}
  get env() { return this.ctx.env ?? process.env; }
  /** SA's request body, sent through the panel's gateway (same model, max_tokens, system, task, effort and JSON schema). */
  async call(call: Call) {
    const body = call.body as { max_tokens: number; system: string; messages: { role: string; content: string }[]; output_config: { effort: 'low' | 'medium' | 'high'; format?: { schema: Record<string, unknown> } } };
    const result = await saCall({
      ...this.ctx.call, agentKey: AGENT_OF[call.tag], tier: tierOf(call.model), system: body.system, user: body.messages[0]!.content, maxTokens: body.max_tokens,
      timeoutMs: call.timeoutMs, effort: body.output_config.effort, ...(body.output_config.format ? { schema: body.output_config.format.schema } : {}),
    });
    this.tally[call.tag] += Math.round(result.costCents * 10_000);
    return result;
  }
}

// ---------------------------------------------------------------------------------------------------------------------

type Pool = { drafts: DraftIdea[]; rubrics: (Rubric | null)[] };

export async function runTwoStepPlan(ctx: TwoStepContext): Promise<{ plan: IdeaV2[]; summary: TwoStepSummary }> {
  const env = ctx.env ?? process.env;
  const now = ctx.now ?? new Date();
  const random = ctx.random ?? Math.random;
  const { input, brands } = ctx;
  const networks = requestedNetworks(input);
  const runner = new Runner(ctx);
  const system = systemText(ctx.snapshots, ctx.leaders);
  const family = ctx.family ?? crypto.randomUUID();
  const format = threadsFormatOn(networks, env);
  const textVersion = ctx.threadsWeek ? (format ? PLAN_TEXT_VERSION_THREADS_WEEK_FMT : PLAN_TEXT_VERSION_THREADS_WEEK) : (format ? PLAN_TEXT_VERSION_V4_FMT : PLAN_TEXT_VERSION_V4);
  const context = draftContext(ctx.trends, networks, family, ctx.leaders, textVersion);
  const target = poolSize(input.ideaCount);
  const judgeContext = ctx.call;
  const voice = ctx.snapshots.map(item => `${item.name}: ${item.kit?.voice ?? ''}`).join(' | ');
  const judgeItems = (drafts: readonly DraftIdea[]): JudgeItem[] => drafts.map((idea, i) => ({ i, brand: ctx.snapshots.find(item => item.slug === idea.brand)?.name ?? idea.brand, title: idea.title, hook: idea.hook, drafts: [`${idea.ie.channels.map(channel => channel.network).join('+')}: ${idea.hook.slice(0, 200)}`] }));

  // ---- 1. strategist (first error statuses and network errors keep their own meaning: nothing was produced yet)
  const strategist = async (count: number, extra: { avoidTitles?: string[]; needBrands?: string[] } = {}) => {
    const response = await runner.call({
      feature: 'plan', tag: 'strategist', model: strategistModel(env), estimate: 200_000, timeoutMs: 170_000,
      body: {
        max_tokens: maxTokens.strategist(count), system,
        messages: [{ role: 'user', content: strategistPrompt(input, brands, networks, count, ctx.research, ctx.trends, ctx.leaders.length > 0, now, { ...extra, ...(ctx.threadsWeek ? { threadsWeek: ctx.threadsWeek } : {}), ...(ctx.slots ? { slots: ctx.slots } : {}) }) }],
        output_config: { effort: effortOf(env.PLAN_STRATEGIST_EFFORT, 'medium'), format: { type: 'json_schema', schema: strategistJsonSchema } },
      },
    });
    return salvageIdeas(response.text);
  };
  const candidates: DraftIdea[] = candidateDrafts(await strategist(target), input, brands, context);

  // Everything after the first successful answer fails as a rejected output (retryable, nothing is saved), except a spent budget.
  try {
    const missingBrands = () => brands.filter(slug => !candidates.some(idea => idea.brand === slug));
    if (candidates.length < input.ideaCount || missingBrands().length) {
      const more = candidateDrafts(await strategist(Math.max(input.ideaCount - candidates.length, missingBrands().length, 3) + (target - input.ideaCount), { avoidTitles: candidates.map(idea => idea.title), needBrands: missingBrands() }), input, brands, context, new Set(candidates.map(idea => idea.title.toLowerCase())));
      candidates.push(...more);
    }
    if (candidates.length < input.ideaCount || missingBrands().length) throw new PlanPipelineError('INVALID_MODEL_OUTPUT');

    // ---- 2. score every candidate, select
    const review = await judgeIdeas(judgeContext, judgeItems(candidates), input.language, voice);
    const prepared = prepareScoresV2(candidates, review.rubrics, ctx.trends, now, { own: ctx.own });
    const chosen = selectIdeas(candidates.map((idea, index) => ({ brand: idea.brand, hookType: idea.ie.analysis.hook.type, networks: targetsOf(idea), leader: Boolean(idea.ie.lineage), value: preparedValue(prepared[index]) })), input.ideaCount, networks, brands);
    let drafts = chosen.map(index => candidates[index]);
    let rubrics: (Rubric | null)[] = chosen.map(index => review.rubrics[index]);
    const scored = finishScoresV2(drafts, prepareScoresV2(drafts, rubrics, ctx.trends, now, { own: ctx.own }), rubrics);

    // ---- 3. one rewrite pass for the weak ones; the better of the two versions stays
    let rewritten = 0;
    const weakMax = Number(env.PLAN_REWRITE_MAX ?? 4);
    const weak = env.PLAN_REWRITE === '0' ? [] : scored.map((idea, index) => ({ index, low: Math.min(idea.ie.scores.sell, idea.ie.scores.viral), idea }))
      .filter(item => item.low < WEAK_BELOW && !item.idea.ie.lineage).sort((a, b) => a.low - b.low).slice(0, Number.isFinite(weakMax) ? Math.max(0, weakMax) : 4);
    if (weak.length) {
      try {
        const response = await runner.call({
          feature: 'plan', tag: 'rewrite', model: strategistModel(env), estimate: 100_000, timeoutMs: 120_000,
          body: {
            max_tokens: maxTokens.rewrite(weak.length), system,
            messages: [{ role: 'user', content: rewritePrompt(input, brands, networks, weak.map(item => ({
              title: item.idea.title, hook: item.idea.hook, brand: item.idea.brand, motive: item.idea.ie.analysis.motive, hookType: item.idea.ie.analysis.hook.type, stage: item.idea.ie.analysis.awareness,
              ctaKind: item.idea.ie.analysis.cta.kind, proof: item.idea.proof,
              weak: [item.idea.ie.scores.sell < WEAK_BELOW ? 'selling power' : '', item.idea.ie.scores.viral < WEAK_BELOW ? 'shareability' : ''].filter(Boolean),
            })), now, false, ctx.threadsWeek) }],
            output_config: { effort: effortOf(env.PLAN_STRATEGIST_EFFORT, 'medium'), format: { type: 'json_schema', schema: strategistJsonSchema } },
          },
        });
        const raws = salvageIdeas(response.text).slice(0, weak.length);
        // Rewrites are read with a throwaway context (leader lineage never passes through a rewrite), then the original lineage is kept.
        const fresh = raws.map(raw => candidateDrafts([raw], input, brands, draftContext(ctx.trends, networks, family, [], textVersion))[0] ?? null)
          .map((draft, position) => draft && draft.brand === weak[position].idea.brand ? draft : null);
        const usable = fresh.map((draft, position) => draft ? { draft, position } : null).filter((item): item is { draft: DraftIdea; position: number } => item !== null);
        if (usable.length) {
          const second = await judgeIdeas(judgeContext, judgeItems(usable.map(item => item.draft)), input.language, voice);
          const secondPrepared = prepareScoresV2(usable.map(item => item.draft), second.rubrics, ctx.trends, now, { own: ctx.own });
          const firstPrepared = prepareScoresV2(drafts, rubrics, ctx.trends, now, { own: ctx.own });
          usable.forEach((item, k) => {
            const slot = weak[item.position].index;
            if (preparedValue(secondPrepared[k]) > preparedValue(firstPrepared[slot])) {
              drafts = drafts.map((draft, i) => i === slot ? { ...item.draft, plannedOffsetDays: draft.plannedOffsetDays } : draft);
              rubrics = rubrics.map((rubric, i) => i === slot ? second.rubrics[k] : rubric);
              rewritten++;
            }
          });
        }
      } catch (error) { if (isBudgetStop(error)) throw error; /* a failed rewrite keeps the original ideas */ }
    }

    // ---- 3b. a Threads week: every selected idea gets its own free slot (its kind and weekday) before the texts are written
    if (ctx.threadsWeek) drafts = assignThreadsSlots(drafts, ctx.threadsWeek.slots);
    // ---- 3a. panel: every selected idea gets its own free slot of the brand's grid (its Instagram format and day), like a Threads week
    if (ctx.slots) drafts = assignPanelSlots(drafts, ctx.slots);
    // ---- 3c. a plan of several weeks: every week carries its own Threads posts, not only the first one (THR-PLAN-W2)
    else drafts = ensureThreadsCoverage(drafts, networks, now);

    // ---- 4. copywriter for the selected ideas only (+ shadow comparison)
    const items: CopyItem[] = drafts.map((idea, ref) => ({
      ref, brand: idea.brand, title: idea.title, hook: idea.hook, audience: idea.audience, proof: idea.proof, cta: idea.cta, ctaKind: idea.ie.analysis.cta.kind,
      motive: idea.ie.analysis.motive, hookType: idea.ie.analysis.hook.type, stage: idea.ie.analysis.awareness, segment: idea.ie.analysis.segment.who, whyItWorks: idea.ie.analysis.whyItWorks,
      targets: idea.ie.channels.map(channel => channel.network === 'threads' ? { network: 'threads', kind: channel.kind } : { network: channel.network, format: channel.format }),
    }));
    const writerModel = copyModel(env), checkModel = shadowModel(env);
    const writeAll = (model: string, tag: 'copy' | 'shadow', only: readonly number[]) => writeCopy(runner, { ctx, system, input, items, only, model, tag, networks, drafts, now, env });
    const useShadow = shadowEnabled(env) && checkModel !== writerModel;
    const [written, shadowCopy] = await Promise.all([writeAll(writerModel, 'copy', drafts.map((_, i) => i)), useShadow ? writeAll(checkModel, 'shadow', drafts.map((_, i) => i)).catch(() => null) : Promise.resolve(null)]);
    // retry only the ideas the writer left without a usable text, once
    const missing = drafts.map((_, i) => i).filter(i => !written.has(i));
    // a Threads week asks once more: its posts must also pass the Threads rules one by one, and one miss would waste the whole week
    for (let attempt = 0; attempt < (ctx.threadsWeek ? 2 : 1); attempt++) {
      const still = missing.filter(i => !written.has(i));
      if (still.length) for (const [i, channels] of await writeAll(writerModel, 'copy', still)) written.set(i, channels);
    }
    if (drafts.some((_, i) => !written.has(i))) throw new PlanPipelineError('INVALID_MODEL_OUTPUT');

    // ---- 5. blind pair comparison
    let shadow: TwoStepSummary['shadow'] = null;
    const verdicts = new Map<number, PairVerdict>();
    if (useShadow) {
      if (shadowCopy && shadowCopy.size) {
        const flips = new Map<number, boolean>();
        const pairs = [...shadowCopy.keys()].filter(i => written.has(i)).map(i => { const flip = random() < 0.5; flips.set(i, flip); return pairItem(i, drafts[i], written.get(i)!, shadowCopy.get(i)!, flip); });
        try {
          const response = await runner.call({
            feature: 'idea-analysis', tag: 'judge', model: judgeModel(env), estimate: 40_000, timeoutMs: 60_000,
            body: { max_tokens: maxTokens.pairs, system: pairJudgeSystem, messages: [{ role: 'user', content: pairPrompt(pairs, input.language, voice) }], output_config: { effort: 'low' } },
          });
          for (const [i, verdict] of parsePairs(response.text, flips)) verdicts.set(i, verdict);
        } catch (error) { if (isBudgetStop(error)) throw error; /* no verdict: the cheap texts stay */ }
        const lost = [...verdicts.values()].filter(verdict => verdict === 'shadow').length;
        shadow = { pairs: verdicts.size, writerLost: lost, fallback: verdicts.size === 0 };
      } else shadow = { pairs: 0, writerLost: 0, fallback: true };
    }

    // ---- 6. final drafts: the texts of the winner of each pair, then the final scores
    const finalDrafts: DraftIdea[] = drafts.map((idea, i) => {
      const verdict = verdicts.get(i);
      const useCheck = verdict === 'shadow' && shadowCopy?.has(i);
      const channels = useCheck ? shadowCopy!.get(i)! : written.get(i)!;
      return { ...idea, ie: { ...idea.ie, channels, copy: { writer: useCheck ? checkModel : writerModel, ...(verdict && useShadow ? { shadow: { model: checkModel, verdict: verdict === 'shadow' ? 'shadow' as const : verdict } } : {}) } } };
    });
    const plan = finishScoresV2(finalDrafts, prepareScoresV2(finalDrafts, rubrics, ctx.trends, now, { own: ctx.own }), rubrics);
    validatedPlanV2(plan, input, brands);

    const t = runner.tally;
    const summary: TwoStepSummary = {
      pool: candidates.length, selected: plan.length, rewritten, copyModel: writerModel, shadow,
      costMicros: { ...t, total: t.strategist + t.copy + t.shadow + t.judge + t.rewrite },
    };
    console.info(`[plan-pipeline] pool=${summary.pool} selected=${summary.selected} rewritten=${rewritten} copy=${writerModel} shadowPairs=${shadow?.pairs ?? 0} writerLost=${shadow?.writerLost ?? 0}${shadow && shadow.pairs ? ` share=${(shadow.writerLost / shadow.pairs).toFixed(2)}` : ''} costUsd=${(summary.costMicros.total / 1e6).toFixed(4)} (strategist ${(t.strategist / 1e6).toFixed(4)} rewrite ${(t.rewrite / 1e6).toFixed(4)} copy ${(t.copy / 1e6).toFixed(4)} shadow ${(t.shadow / 1e6).toFixed(4)} judge ${(t.judge / 1e6).toFixed(4)})`);
    return { plan, summary };
  } catch (error) {
    if (isBudgetStop(error) || error instanceof PlanPipelineError) throw error;
    // Money was spent but nothing usable came out: a known failure (retryable), not an unknown one.
    throw new PlanPipelineError('INVALID_MODEL_OUTPUT');
  }
}

/** One copywriter call for the given idea indexes; returns the usable channels per index (only ideas with at least one valid target draft). */
async function writeCopy(runner: Runner, options: { ctx: TwoStepContext; system: string; input: PlanRequest; items: CopyItem[]; only: readonly number[]; model: string; tag: 'copy' | 'shadow'; networks: readonly IdeaNetwork[]; drafts: readonly DraftIdea[]; now: Date; env: NodeJS.ProcessEnv }): Promise<Map<number, IdeaChannel[]>> {
  const { items, only, drafts } = options;
  const chosenItems = only.map(i => items[i]);
  const result = new Map<number, IdeaChannel[]>();
  const strong = options.model.includes('sonnet') || options.model.includes('opus') || options.model.includes('fable');
  let text = '';
  try {
    const response = await runner.call({
      feature: 'plan-copy', tag: options.tag, model: options.model, estimate: options.tag === 'shadow' ? 150_000 : 60_000, timeoutMs: 150_000,
      body: {
        max_tokens: maxTokens.copy(chosenItems.length), system: options.system,
        messages: [{ role: 'user', content: copywriterPrompt(options.input, chosenItems, options.now, false, options.ctx.threadsWeek, threadsFormatOn(options.networks, options.env)) }],
        output_config: { effort: effortOf(options.tag === 'shadow' || strong ? options.env.PLAN_STRATEGIST_EFFORT : options.env.PLAN_COPY_EFFORT, strong ? 'medium' : 'low'), format: { type: 'json_schema', schema: copywriterJsonSchema } },
      },
    });
    text = response.text;
  } catch (error) {
    // A provider or network failure leaves these ideas «missing»: the caller retries once (writer) or ignores the shadow.
    if (isBudgetStop(error)) throw error;
    return result;
  }
  for (const row of salvageIdeas(text)) {
    const ref = typeof row.ref === 'number' ? Math.trunc(row.ref) : -1;
    if (!only.includes(ref) || result.has(ref)) continue;
    const targets = new Set(targetsOf(drafts[ref]));
    const channels = normalizeChannels(row.channels, options.networks).filter(channel => targets.has(channel.network));
    if (channels.length) result.set(ref, channels);
  }
  return result;
}
