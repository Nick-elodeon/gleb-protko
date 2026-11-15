import { costMicros, modelPrice } from './model-prices';

// Money for the workspace AI spend limit (USD micros; 1 USD = 1_000_000). Pure, no server imports: the generation
// worker and the tests share it. Claude prices live in inbox-ai-pricing.ts (verified 2026-11-14,
// https://platform.claude.com/docs/en/about-claude/pricing); this file adds Gemini and the safe fallbacks.
// Rule: an unknown model is NEVER free. It is priced at the most expensive known rate of its provider.

export type AiFeature = 'carousel' | 'revision' | 'image' | 'plan' | 'ads' | 'montage' | 'remix' | 'inbox' | 'research' | 'other';
export const AI_FEATURES: readonly AiFeature[] = ['carousel', 'revision', 'image', 'plan', 'ads', 'montage', 'remix', 'inbox', 'research', 'other'];
export type SpendUsage = {
  inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheCreationInputTokens?: number;
  thoughtsTokens?: number; imageOutputTokens?: number; textOutputTokens?: number;
};

/** USD per 1M tokens (= micro-USD per token). */
type GeminiRates = { input: number; textOutput: number; imageOutput: number; source: string; verified: boolean };
export const GEMINI_PRICES: Readonly<Record<string, GeminiRates>> = Object.freeze({
  // https://aistudio.google.com/docs/pricing (fetched 2026-11-15), Standard tier, paid.
  'gemini-3.1-flash-lite-image': { input: 0.25, textOutput: 1.5, imageOutput: 30, source: 'aistudio.google.com/docs/pricing 2026-11-15', verified: true },
  // Same page: $0.75/$3.75 through 2026-12-31, $1.50/$7.50 from 2027-01-01. The higher 2027 rate is used so the limit never under-counts.
  'gemini-3.8-flash': { input: 1.5, textOutput: 7.5, imageOutput: 7.5, source: 'aistudio.google.com/docs/pricing 2026-11-15 (2027 rate)', verified: true },
});
/** [UNVERIFIED] fallback for any other gemini-* model: the highest rates seen above. */
const GEMINI_FALLBACK: GeminiRates = { input: 1.5, textOutput: 7.5, imageOutput: 30, source: 'fallback [UNVERIFIED]', verified: false };
/** [UNVERIFIED] fallback for a Claude model missing from the verified table: opus-5-5 rates (the most expensive known). */
const CLAUDE_FALLBACK_MODEL = 'claude-opus-5-5';
/** Cost of one 1K image when the provider returned no usage at all: ~$0.0336 listed, rounded up. */
export const IMAGE_FALLBACK_MICROS = 40_000;

const n = (value: number | undefined) => (Number.isFinite(value) && (value as number) > 0 ? Math.floor(value as number) : 0);

/** Cost of one provider call in USD micros, rounded up. Never throws; unknown models use the conservative fallback. */
export function usageCostMicros(provider: string, model: string, usage: SpendUsage | undefined): number {
  const u = usage ?? {};
  if (provider === 'gemini') {
    const rate = GEMINI_PRICES[model] ?? GEMINI_FALLBACK;
    const input = n(u.inputTokens), image = n(u.imageOutputTokens);
    // When the provider does not split output modalities, all candidate tokens are priced as image output (worst case).
    const split = u.imageOutputTokens !== undefined || u.textOutputTokens !== undefined;
    const text = split ? n(u.textOutputTokens) : 0;
    const other = split ? 0 : n(u.outputTokens);
    const usd = input * rate.input + (text + n(u.thoughtsTokens)) * rate.textOutput + (image + other) * rate.imageOutput;
    return Math.ceil(usd); // USD/MTok × tokens = micro-USD
  }
  const known = modelPrice(model)?.verified ? model : CLAUDE_FALLBACK_MODEL;
  return costMicros(known, {
    inputTokens: n(u.inputTokens), outputTokens: n(u.outputTokens), cacheReadTokens: n(u.cachedInputTokens),
    cacheWriteTokens: n(u.cacheCreationInputTokens),
  });
}

/**
 * Pre-call estimates (worst realistic case per feature), used only to decide whether a call may start and to reserve
 * money while it runs; the settled cost replaces them. Sonnet 5.5 $2/$10 per MTok, Gemini image about $0.034 each.
 */
export const AI_ESTIMATE_MICROS: Readonly<Record<AiFeature, number>> = Object.freeze({
  carousel: 600_000, // composer (up to 16k out) + repair round + up to 4 images
  revision: 450_000,
  image: 50_000,
  plan: 300_000, // max_tokens 16000 = $0.16 out + prompt
  ads: 120_000,
  montage: 150_000,
  remix: 200_000, // W2 planner: transcript text + analysis summary in, JSON plan of 3 variants out (REMIX-pipeline: about $0.03-0.20 per remix)
  inbox: 20_000,
  research: 50_000,
  other: 50_000,
});
/** Voice transcription of up to 1.5 MB audio on gemini-3.8-flash: well below a cent, reserved at 2 cents. */
export const VOICE_ESTIMATE_MICROS = 20_000;

export const formatUsd = (micros: number) => `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`;
