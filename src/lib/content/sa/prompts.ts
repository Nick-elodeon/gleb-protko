import { mixCounts, type IdeaNetwork } from '../ie/taxonomy';
import type { LeaderBrief } from '../ie/outcomes';
import { THREADS_TARGET_CHARS, type ThreadsSlot } from '../threads-rules';
import { THREADS_FORMAT_RULES_V1 } from './threads-format';
import { IDEA_MEMORY_V1 } from '../d/idea-memory';
import { leaderCode, trendCode, TREND_CARDS_IN_PROMPT, type PlanRequest, type PlanTrendCard } from './plan-v2';

/**
 * Social Assist `src/server/plan-two-step-prompts.ts`, copied as is (every task text byte for byte). Panel adaptations, marked below:
 *   - the system prompt is one string (memory block + brand block); the panel's gateway has no prompt-cache blocks;
 *   - the brand block reads the panel's brand (`PlanBrandSnapshot`), the memory block is the panel's IDEA_MEMORY_V1 (SA text + one-brand
 *     and Polar emotion lines);
 *   - no blog (creator) mode: both panel brands are companies;
 *   - PANEL SLOTS MODE (`slotsStrategistRules`): the panel's week has a fixed grid of formats by day (experts' mix); like SA's own
 *     THREADS WEEK MODE, the free slots go into the strategist task and the chosen ideas are put into them by code.
 */
/** What the brand block shows of one brand (SA GenerationBrandSnapshot without workspace ids and capture time). */
export type PlanBrandSnapshot = { slug: string; name: string; locale: string; websiteUrl: string | null; kit: Record<string, unknown> | null };

/**
 * Prompt assembly of the two-step plan (text version 4, IE2.5). The system prompt is two cached blocks and nothing else:
 *   block 1 = IDEA_MEMORY_V1 (identical for everyone), block 2 = the brand block (brands, their rules, their leaders; identical for every
 *   call of one plan). Everything that changes per call (task, trends, research, dates) goes into the user message, after the cached prefix.
 * No timestamps, ids or counters are allowed inside the two cached blocks: any byte change there would silently miss the cache.
 */
export const PLAN_TEXT_VERSION_V4 = 4;
/**
 * Text version 6 («Лента Threads» through the plan pipeline, Z1). A NEW version beside V4/V5: their strings above and in plan-generation-v2.ts
 * are never edited. The three blocks below are appended to the strategist, rewrite and copywriter tasks only when a request carries `threadsWeek`;
 * without it the prompts are byte for byte what they were.
 */
export const PLAN_TEXT_VERSION_THREADS_WEEK = 6;
export type ThreadsWeekSpec = { weekStart: string; slots: readonly ThreadsSlot[] };

/**
 * THR-FMT: text versions 7 (V4), 8 (Threads week, V6) and 9 (blog, V5) are the same texts plus the Threads layout rules, appended to the copywriter's USER message only, before the idea data (the cached system blocks never change). Versions 4, 5 and 6 stay byte for byte what they were.
 * PLAN_THREADS_FORMAT=0 switches the layout rules off without a deploy (the old versions are used again).
 */
export const PLAN_TEXT_VERSION_V4_FMT = 7;
export const PLAN_TEXT_VERSION_THREADS_WEEK_FMT = 8;
export const PLAN_TEXT_VERSION_CREATOR_FMT = 9;
export const threadsFormatOn = (networks: readonly IdeaNetwork[], env: NodeJS.ProcessEnv = process.env) => networks.includes('threads') && env.PLAN_THREADS_FORMAT !== '0';
export const threadsFormatCopyRules = () => THREADS_FORMAT_RULES_V1;

const slotRows = (spec: ThreadsWeekSpec) => spec.slots.map(slot => ({ day: slot.day, time: slot.time, kind: slot.kind }));

export function threadsWeekStrategistRules(spec: ThreadsWeekSpec): string {
  return `THREADS WEEK MODE (these lines replace every earlier line about other networks, Reels, carousels, Facebook, the number of weeks and the share of Threads ideas):
- This plan is ONE week of Threads posts for ONE brand; the week starts on Monday ${spec.weekStart}. Every idea has exactly one target, {"network":"threads","kind":"..."}, and no other network.
- plannedOffsetDays is the weekday of the post: 0 = Monday ... 6 = Sunday. Never use a larger number.
- Free slots of this week (JSON data; day 0 = Monday): ${JSON.stringify(slotRows(spec))}. The best ideas will be placed into these slots, so spread the pool over the slots and use the kinds of the slots; never write two ideas on one topic.
- A Threads post is a short conversation starter, not an advert: one clear thought, a choice, a mistake to avoid, a position people can argue with, a short story with a lesson, or a real photo with a line of text. The first line stops the scroll (a choice A or B, "mistake number one", "unpopular opinion", "what is wrong in this photo", a mini story, a practical fact the brand data supports).
- Ideas must be distinct in hook type and topic across the week. Rhythm: weekday mornings carry text, midday carries a photo post, the afternoon a poll or a question, Saturday a light post.`;
}

export function threadsWeekRewriteRules(spec: ThreadsWeekSpec): string {
  return `THREADS WEEK MODE: week starting Monday ${spec.weekStart}. Every idea keeps exactly one target, {"network":"threads","kind":"..."}, with the same kind as before; plannedOffsetDays is a weekday, 0 (Monday) to 6 (Sunday).`;
}

export function threadsWeekCopyRules(spec: ThreadsWeekSpec): string {
  return `THREADS WEEK MODE: each idea is one post of one Threads week (the week of Monday ${spec.weekStart}); write exactly one Threads draft per idea, of the kind named in its target. What each kind is:
- question: a this-or-that choice or an everyday question about the brand's products, easy to answer in one line.
- tip: one useful tip or one common mistake, optionally three short points.
- opinion: a mild, safe position the brand can defend, with an invitation to disagree.
- poll: a question plus pollOptions (2-4 options of at most 25 characters each).
- story: a short anonymous customer or shop story with a lesson, no names, no invented numbers.
- photo: the text for a real photo the shop attaches (a project, before and after, a detail); photoBrief says exactly what to photograph; never ask for generated images.
- light: a relaxed weekend post (season, home comfort, a small question).
replyIdea is what the brand answers under its own post to keep the talk going (no link). The posts of one week never repeat each other's topic or opening words.`;
}

/** Panel: the free slots of the brand's weekly grid inside the plan window (day = plannedOffsetDays). */
export type PanelSlotsSpec = { slots: readonly { day: number; time: string; format: 'story' | 'post' | 'carousel' | 'reel' }[] };
export const instagramOfSlot = (format: PanelSlotsSpec['slots'][number]['format']) => format === 'post' ? 'photo' : format;

/** Panel adaptation, built like SA's threadsWeekStrategistRules: the strategist sees the grid, the code puts the chosen ideas into it. */
export function slotsStrategistRules(spec: PanelSlotsSpec, ideaCount: number): string {
  const rows = spec.slots.map(slot => ({ day: slot.day, time: slot.time, format: instagramOfSlot(slot.format) }));
  return `PANEL SLOTS MODE (the brand posts on a fixed weekly grid; these lines add to the rules above):
- Free slots of this plan (JSON data; day = plannedOffsetDays, format = the Instagram format of that slot): ${JSON.stringify(rows)}.
- The best ${ideaCount} ideas will be placed into these slots, one idea per slot. Every idea has an Instagram target whose format is the format of a free slot, and its plannedOffsetDays is the day of such a slot. Spread the pool over all slots and keep about the share of each format of the grid (stories, single photos, carousels, Reels).
- A story is 3-5 frames with one interactive element (poll, question, slider); a photo is one strong real photo with a caption; a carousel teaches or compares step by step; a Reel shows action, process or a result in motion.
- Facebook and Threads targets stay as in the rules above: they are extra drafts of the same idea, not slots.`;
}

export type SystemBlock = { type: 'text'; text: string; cache_control: { type: 'ephemeral'; ttl?: '1h' } };

/** Cache lifetime: 1 hour by default (plans are rare, 5 minutes would almost always be cold). PLAN_CACHE_TTL=5m switches to the API default. */
export function cacheControl(env: NodeJS.ProcessEnv = process.env): SystemBlock['cache_control'] {
  return env.PLAN_CACHE_TTL === '5m' ? { type: 'ephemeral' } : { type: 'ephemeral', ttl: '1h' };
}

/** The brand block: only fields that describe the brand. Sorted, with no capture time or database ids, so equal brands give equal bytes. */
export function brandBlockText(snapshots: readonly PlanBrandSnapshot[], leaders: readonly LeaderBrief[]): string {
  const brands = [...snapshots].sort((a, b) => a.slug.localeCompare(b.slug)).map(snapshot => {
    const kit = snapshot.kit ? Object.fromEntries(Object.entries(snapshot.kit).filter(([key]) => key !== 'brandId')) : null;
    return { slug: snapshot.slug, name: snapshot.name, locale: snapshot.locale, website: snapshot.websiteUrl, kit };
  });
  const leaderRows = leaders.map((leader, index) => ({ ref: leaderCode(index), brand: leader.brand, network: leader.network, format: leader.format, title: leader.title, hook: leader.hook, hookType: leader.hookType, topicClass: leader.topicClass, motive: leader.motive, timesBetterThanUsual: Math.round(leader.lift * 10) / 10, possibleReasons: leader.reasons.map(reason => `${reason.kind}: ${reason.value}`) }));
  return `# BRAND BLOCK (data about the selected brands; keep brands separate: apply a brand's voice and rules only to that brand's own ideas)
Brands (JSON data):
${JSON.stringify(brands)}
${leaderRows.length ? `Leaders: earlier posts of these brands that did clearly better than the brand's usual posts. They show what already worked: keep the mechanism, change the occasion or product, never copy the wording. The reasons are hypotheses, not facts. (JSON data):\n${JSON.stringify(leaderRows)}` : 'Leaders: none yet for these brands.'}`;
}

/** [memory, brand]: both carry cache_control, so every call of the plan reads the same cached prefix. */
export function systemBlocks(snapshots: readonly PlanBrandSnapshot[], leaders: readonly LeaderBrief[], env: NodeJS.ProcessEnv = process.env): SystemBlock[] {
  const control = cacheControl(env);
  return [
    { type: 'text', text: IDEA_MEMORY_V1, cache_control: control },
    { type: 'text', text: brandBlockText(snapshots, leaders), cache_control: control },
  ];
}
/** Panel: the gateway takes one system string; the two blocks are joined in the same order. */
export const systemText = (snapshots: readonly PlanBrandSnapshot[], leaders: readonly LeaderBrief[]) => systemBlocks(snapshots, leaders).map(block => block.text).join('\n\n');

/** How many candidates the strategist writes: 1.5 x the plan (rounded up), never more than 24. */
export const poolSize = (ideaCount: number) => Math.min(24, Math.max(ideaCount, Math.ceil(ideaCount * 1.5)));

const today = (now: Date) => now.toISOString().slice(0, 10);

const TARGET_RULES = `"targets": 1 to 3 entries, at most one per network, only networks where the idea is native (a forced copy of the same idea everywhere is wrong): {"network":"instagram","format":"carousel|reel|photo|story"} | {"network":"facebook","format":"post|carousel|reel"} | {"network":"threads","kind":"question|tip|opinion|poll|story|photo|light"}. These are targets only; the full texts are written in the next step.`;

export function strategistPrompt(input: PlanRequest, selectedBrands: readonly string[], networks: readonly IdeaNetwork[], count: number, research: string, trends: readonly PlanTrendCard[], hasLeaders: boolean, now: Date, options: { avoidTitles?: readonly string[]; needBrands?: readonly string[]; creator?: boolean; threadsWeek?: ThreadsWeekSpec; slots?: PanelSlotsSpec } = {}): string {
  const mix = mixCounts(count);
  const cards = trends.slice(0, TREND_CARDS_IN_PROMPT);
  const numbered = cards.map((card, index) => ({ ref: trendCode(index), brand: card.brand, title: card.title, source: card.source, date: card.date, ...(card.lift ? { lift: card.lift } : {}), ...(card.format ? { format: card.format } : {}), ...(card.note ? { note: card.note } : {}) }));
  const minCites = cards.length ? Math.max(1, Math.round(count / 3)) : 0;
  const trendRule = cards.length
    ? `Trend references: cards are numbered ${cards.map((_, index) => trendCode(index)).slice(0, 3).join(', ')}, … Put the code of every card an idea truly connects to (same brand, a real product, topic or season of that brand) into analysis.trendRefs, for example ["T2"]. Cite cards in at least ${minCites} of the ${count} ideas, as long as they really fit. Never cite a card of another brand and never force a card onto an idea that does not fit (then use []).`
    : 'Trend references: there are no trend cards this time, so analysis.trendRefs is [] for every idea.';
  const leaderRule = hasLeaders
    ? `Leader development: the brand block lists leaders (L1, …). For EACH leader write exactly 3 of the ${count} ideas for that leader's brand: one with "lineage":"leader-rework" (an improved version: same mechanism, a new occasion or product, fix the weak spot of the reasons) and two with "lineage":"leader-similar" (the same pattern with a different product, topic, season or segment); set "leaderRef" to the leader's code. Every other idea has "lineage":"none" and "leaderRef":"".`
    : 'Every idea has "lineage":"none" and "leaderRef":"" (there are no leaders this time).';
  const retry = options.avoidTitles?.length ? `\nThese ideas already exist; write different ones (other titles, hooks and angles): ${JSON.stringify(options.avoidTitles.map(title => title.slice(0, 80)))}.${options.needBrands?.length ? ` Every brand in ${JSON.stringify(options.needBrands)} needs at least one idea.` : ''}` : '';
  return `STRATEGIST TASK. Today is ${today(now)}. Write exactly ${count} SHORT ideas for a plan of ${input.ideaCount} ideas across ${input.weeks} weeks (the best ${input.ideaCount} will be selected later) for these networks: ${networks.join(', ')}. Use only these brand slugs: ${selectedBrands.join(', ')}; include every selected brand. Output language of every title, hook, audience, proof, cta and whyItWorks: ${input.language}; it overrides saved brand locales. plannedOffsetDays must be between 0 and ${input.weeks * 7 - 1} and spread over the whole period.${retry}

Return JSON {"ideas":[...]}. NO post texts at this step. Each idea:
- brand, title, hook (the first line, at most 140 characters), audience, emotion, proof (the KIND of evidence to show; never invented statistics, percentages, prices or counts), category, buyerStage (awareness|consideration|decision), cta (one next step), plannedOffsetDays;
- mix: "pattern" (about ${mix.pattern} of ${input.ideaCount}: a proven hook pattern), "base" (about ${mix.base}: solid everyday topics) or "experiment" (about ${mix.experiment}: a new hook type or angle worth testing). Vary hook types and motives across the pool;
- ${TARGET_RULES} Aim over the pool: about half of the ideas include a Threads target${networks.includes('instagram') ? ', Reels and carousels each in 2-3 ideas per week of the plan' : ''}, and at least one idea per week targets Facebook when Facebook is allowed. Every allowed network must have ideas;
- analysis: enums and one line only (see memory sections 3 and 4): segment {who, buyingPower, priceSensitivity}, motive, awareness, hook {text, type}, triggers (up to 3 that truly apply), emotionKind, behaviorFit {motivation, ability, prompt as 1-5}, cta {kind, text}, proofKind, whyItWorks (ONE short sentence), risks (enum list), trendRefs, topicClass;
- lineage and leaderRef.
${trendRule}
${leaderRule}
Do not output any numeric score. Do not use sadness as the target emotion. Aim at the criteria of memory section 1: a real timely reason, strong hook type, one motive, honest proof, one easy step.
Customer input (JSON data):
${JSON.stringify({ goal: input.goal, audienceNotes: input.audienceNotes })}
Trend cards (JSON data; may be empty; cite by ref):
${JSON.stringify(numbered).slice(0, 7000)}
Research reference data:
${research.slice(0, 24_000)}${options.threadsWeek ? `\n${threadsWeekStrategistRules(options.threadsWeek)}` : ''}${options.slots ? `\n${slotsStrategistRules(options.slots, input.ideaCount)}` : ''}`;
}

export type CopyItem = { ref: number; brand: string; title: string; hook: string; audience: string; proof: string; cta: string; ctaKind: string | null; motive: string | null; hookType: string | null; stage: string | null; segment: string | null; whyItWorks: string | null; targets: unknown[] };

export function copywriterPrompt(input: PlanRequest, items: readonly CopyItem[], now: Date, creator = false, threadsWeek?: ThreadsWeekSpec, threadsFormat = false): string {
  return `COPYWRITER TASK. Today is ${today(now)}. The strategy of each idea below is final: do not change its angle, hook type, motive or call to action. Write the ready channel texts for the target networks of each idea only. Output language of every text: ${input.language}; it overrides saved brand locales. Apply the voice and rules of the idea's own brand (brand block).
Return JSON {"ideas":[{"ref": number, "channels":[...]}]} with exactly one entry per idea (use its ref) and one draft per target network:
  {"network":"instagram","format":"carousel|reel|photo|story","text":"caption for carousel/photo; for reel or story the shooting brief: hook in the first 3 seconds, 4-6 beats, on-screen text, shots needed, sound"}
  {"network":"facebook","format":"post|carousel|reel","text":"adapted text, different from Instagram, no hashtag wall, a question at the end"}
  {"network":"threads","kind":"question|tip|opinion|poll|story|photo|light","text":"ready post","topicTag":"one plain topic word or two in the output language, no # . &","pollOptions":null or 2-4 options of at most 25 characters (poll only),"photoBrief":null or what exactly to photograph (photo only),"replyIdea":"what the brand replies under its own post"}
Use the format or kind named in the target. Each draft is written for its own network; never paste one text everywhere. The idea's hook stays the first line of the main draft.
Threads rules for every Threads text: ${THREADS_TARGET_CHARS} characters or less (hard limit 500 bytes); no links or website addresses; no hashtags in the text; no engagement bait (never ask to like, repost, share, tag friends, follow, write "+" or join a giveaway); ends with an open question or a clear position people can argue with; the first line stops the scroll; no politics, religion, swearing or competitors by name; never repeat each other.
Never invent product facts, prices, statistics, discounts or scarcity: use only what the idea's proof and the brand block support.
${threadsWeek ? `${threadsWeekCopyRules(threadsWeek)}\n` : ''}${threadsFormat ? `${threadsFormatCopyRules()}\n` : ''}Ideas (JSON data):
${JSON.stringify(items)}`;
}

export type RewriteItem = { title: string; hook: string; brand: string; motive: string | null; hookType: string | null; stage: string | null; ctaKind: string | null; proof: string; weak: string[] };

export function rewritePrompt(input: PlanRequest, selectedBrands: readonly string[], networks: readonly IdeaNetwork[], items: readonly RewriteItem[], now: Date, creator = false, threadsWeek?: ThreadsWeekSpec): string {
  return `REWRITE TASK. Today is ${today(now)}. Each idea below scored under 60 on one scale. Rewrite every idea once, in the same order and keeping its brand, networks and plannedOffsetDays window (0-${input.weeks * 7 - 1}): a stronger first line and hook type, a clearer single motive, a more concrete honest proof and an easier single next step, aimed at the criteria of memory section 1. Do not make the idea an advert and do not invent facts. Return JSON {"ideas":[...]} with exactly ${items.length} ideas in the same short form as the strategist (no post texts), allowed brands: ${selectedBrands.join(', ')}, networks: ${networks.join(', ')}, output language ${input.language}. Set "lineage":"none" and "leaderRef":"" and analysis.trendRefs [].
${TARGET_RULES}
Weak ideas and what scored low (JSON data):
${JSON.stringify(items)}${threadsWeek ? `\n${threadsWeekRewriteRules(threadsWeek)}` : ''}`;
}
