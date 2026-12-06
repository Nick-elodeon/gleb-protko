import { z } from "zod";
import {
  awarenessLevels, buyingPowers, ctaKinds, emotionKinds, facebookFormats, hookTypes, ideaThreadsKinds, instagramFormats, isOneOf,
  mixRoles, motives, priceSensitivities, proofKinds, riskKinds, topicClasses, triggerKinds, IE_POLICY_VERSION,
  type Awareness, type RiskKind, type TriggerKind,
} from "./taxonomy";

/**
 * Idea engine schemas (ported from Social Assist src/lib/idea-engine/schema.ts, adapted to the panel's businesses).
 * `ideaEngineMeta` is what is stored under `content_ideas.details.ie` and what the plan board reads. Every analysis field is
 * nullable on purpose: a missing field is shown as «нет данных», never invented. The model returns attributes only; the
 * numbers come from scores.ts. Old ideas have no `ie` and render as before.
 */

const text = (max: number) => z.string().trim().max(max);

export const ideaChannel = z.discriminatedUnion("network", [
  // `text` is the caption for carousel/photo posts and the shooting brief for reels and stories.
  z.object({ network: z.literal("instagram"), format: z.enum(instagramFormats), text: text(1200) }),
  z.object({ network: z.literal("facebook"), format: z.enum(facebookFormats), text: text(1200) }),
  z.object({
    network: z.literal("threads"), kind: z.enum(ideaThreadsKinds), text: text(1000), topicTag: text(50),
    pollOptions: z.array(text(25)).max(4).nullable(), photoBrief: text(300).nullable(), replyIdea: text(300).nullable(),
  }),
]);
export type IdeaChannel = z.infer<typeof ideaChannel>;
export type ThreadsChannel = Extract<IdeaChannel, { network: "threads" }>;

export const analysisCard = z.object({
  segment: z.object({ who: text(160).nullable(), buyingPower: z.enum(buyingPowers), priceSensitivity: z.enum(priceSensitivities).nullable() }),
  motive: z.enum(motives).nullable(), jtbd: text(200).nullable(), awareness: z.enum(awarenessLevels).nullable(),
  hook: z.object({ text: text(140).nullable(), type: z.enum(hookTypes).nullable() }),
  triggers: z.array(z.enum(triggerKinds)).max(3), emotionKind: z.enum(emotionKinds).nullable(),
  behaviorFit: z.object({ motivation: z.number().int().min(1).max(5), ability: z.number().int().min(1).max(5), prompt: z.number().int().min(1).max(5) }).nullable(),
  cta: z.object({ kind: z.enum(ctaKinds).nullable(), text: text(200).nullable() }),
  proofKind: z.enum(proofKinds).nullable(),
  whyItWorks: text(280).nullable(),
  risks: z.array(z.object({ kind: z.enum(riskKinds), text: text(160).nullable() })).max(3),
  trendRefs: z.array(text(80)).max(3), topicClass: z.enum(topicClasses).nullable(),
}).strict();
export type AnalysisCard = z.infer<typeof analysisCard>;

const num01 = z.number().min(0).max(1);
const scoreSource = z.enum(["data", "mixed", "ai", "rules"]);
const scorePart = z.object({ key: z.string().max(24), value: z.number().min(0).max(100), weight: z.number().min(0).max(1), kind: z.enum(["data", "ai", "rules"]) });
export const scoreEntry = z.object({ source: scoreSource, capped: z.boolean(), dataShare: num01, parts: z.array(scorePart).max(8) });
const rubricValue = z.number().min(1).max(5);
export const scoreBasis = z.object({
  formula: z.string().max(16), confidence: z.enum(["low", "medium", "high"]), judge: z.enum(["ok", "unavailable"]),
  nOwn: z.number().int().min(0), nCross: z.number().int().min(0),
  rubric: z.object({ hook: rubricValue.optional(), concrete: rubricValue.optional(), share: rubricValue.optional(), step: rubricValue.optional(), brandFit: rubricValue.optional(), season: rubricValue.optional() }).nullable(),
  // via: who found the match (the model cited the card, or the shared-word matcher).
  trends: z.array(z.object({ id: text(80), title: text(120), source: text(24), via: z.enum(["model", "keywords"]).optional() })).max(3),
  // The format of the brand's own posts that shaped the score and how much better/worse than the brand's usual post they did (×).
  own: z.object({ format: text(16), lift: z.number().min(0).max(100) }).optional(),
  // The business had no trend card at all, so the trend number rests on the AI reading only and is labelled as such.
  noTrends: z.boolean().optional(),
  trend: scoreEntry, viral: scoreEntry, sell: scoreEntry,
});
export type ScoreBasis = z.infer<typeof scoreBasis>;
export const ideaScores = z.object({ trend: z.number().int().min(0).max(100), viral: z.number().int().min(0).max(100), sell: z.number().int().min(0).max(100) });
export type IdeaScores = z.infer<typeof ideaScores>;

/** Stored under details.ie. */
export const ideaEngineMeta = z.object({
  policy: z.literal(IE_POLICY_VERSION),
  /** Version of the prompt text inside policy 2 (1 = the panel's first idea engine text). */
  textVersion: z.number().int().min(1).max(30),
  /** This idea develops a leader (an earlier post that beat the brand's norm). `leaderId` is the idea_leaders row. */
  lineage: z.enum(["leader-rework", "leader-similar"]).optional(), leaderId: z.string().max(40).optional(),
  /** The plan run the idea came from. */
  family: z.string().max(64), mix: z.enum(mixRoles).nullable(),
  /** The best idea of its plan and business (highest weighted score), shown as «Лидер плана». */
  planLeader: z.boolean().optional(),
  channels: z.array(ideaChannel).min(1).max(8),
  analysis: analysisCard, scores: ideaScores, scoreBasis,
  /** Social Assist IE2.5: who wrote the channel texts and, when the shadow check ran, which texts the blind reviewer preferred for this idea. */
  copy: z.object({ writer: z.string().max(60), shadow: z.object({ model: z.string().max(60), verdict: z.enum(["writer", "shadow", "tie"]) }).optional() }).optional(),
});
export type IdeaEngineMeta = z.infer<typeof ideaEngineMeta>;

/** Reads `ie` from stored JSON (the details object or `ie` itself). Never throws; anything unreadable is «no analysis» (old ideas). */
export function parseIdeaEngineMeta(value: unknown): IdeaEngineMeta | null {
  let source = value;
  if (typeof source === "string") { try { source = JSON.parse(source); } catch { return null; } }
  if (source && typeof source === "object" && !Array.isArray(source) && "ie" in source) source = (source as Record<string, unknown>).ie;
  const parsed = ideaEngineMeta.safeParse(source);
  return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------------------------------------------------
// Lenient normalisation of the model's analysis block.

const clip = (value: unknown, max: number): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed.slice(0, max) : null;
};
const asObject = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});
const pick = <T extends string>(list: readonly T[], value: unknown): T | null => (isOneOf(list, value) ? value : null);
const score15 = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : Number.NaN;
  return Number.isFinite(n) ? Math.min(5, Math.max(1, Math.round(n))) : null;
};

/**
 * Turns whatever the model wrote into a valid AnalysisCard. Unknown enum values become null, lists are de-duplicated and capped,
 * trend references must exist in `knownTrendIds` (an invented id is dropped). Never throws.
 */
export function normalizeAnalysis(raw: unknown, context: { fallbackAwareness?: Awareness | null; knownTrendIds?: ReadonlySet<string> } = {}): AnalysisCard {
  const source = asObject(raw);
  const segment = asObject(source.segment), hook = asObject(source.hook), cta = asObject(source.cta), fit = asObject(source.behaviorFit);
  const triggers = [...new Set((Array.isArray(source.triggers) ? source.triggers : []).map((value) => pick(triggerKinds, value)).filter((value): value is TriggerKind => value !== null))].slice(0, 3);
  const risks: { kind: RiskKind; text: string | null }[] = [];
  for (const item of Array.isArray(source.risks) ? source.risks : []) {
    const entry = asObject(item), kind = pick(riskKinds, typeof item === "string" ? item : entry.kind);
    if (kind && !risks.some((risk) => risk.kind === kind)) risks.push({ kind, text: clip(entry.text, 160) });
    if (risks.length === 3) break;
  }
  const known = context.knownTrendIds;
  const trendRefs = known ? [...new Set((Array.isArray(source.trendRefs) ? source.trendRefs : []).filter((id): id is string => typeof id === "string" && known.has(id)))].slice(0, 3) : [];
  const motivation = score15(fit.motivation), ability = score15(fit.ability), prompt = score15(fit.prompt);
  return {
    segment: { who: clip(segment.who, 160), buyingPower: pick(buyingPowers, segment.buyingPower) ?? "unknown", priceSensitivity: pick(priceSensitivities, segment.priceSensitivity) },
    motive: pick(motives, source.motive), jtbd: clip(source.jtbd, 200), awareness: pick(awarenessLevels, source.awareness) ?? context.fallbackAwareness ?? null,
    hook: { text: clip(hook.text, 140), type: pick(hookTypes, hook.type) },
    triggers, emotionKind: pick(emotionKinds, source.emotionKind ?? asObject(source.emotion).kind),
    behaviorFit: motivation !== null && ability !== null && prompt !== null ? { motivation, ability, prompt } : null,
    cta: { kind: pick(ctaKinds, cta.kind), text: clip(cta.text, 200) },
    proofKind: pick(proofKinds, source.proofKind),
    whyItWorks: clip(source.whyItWorks, 280), risks, trendRefs,
    topicClass: pick(topicClasses, source.topicClass),
  };
}
