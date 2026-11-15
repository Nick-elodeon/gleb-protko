/**
 * Cost accounting. Prices in cents per million tokens by tier; a model id is mapped to a tier by name
 * («haiku» → fast, otherwise main). Rough on purpose: the budget check uses a worst case before the call,
 * the run row gets the real usage after it.
 */
import { env } from "../env";
import type { AgentModelTier } from "../db/schema";

export const PRICE_CENTS_PER_MTOK: Record<AgentModelTier, { input: number; output: number; cacheRead: number }> = {
  fast: { input: 100, output: 500, cacheRead: 10 },
  main: { input: 300, output: 1500, cacheRead: 30 },
};

export function modelFor(tier: AgentModelTier): string {
  return tier === "fast" ? env().ANTHROPIC_MODEL_FAST : env().ANTHROPIC_MODEL;
}

export function tierOf(model: string): AgentModelTier {
  return /haiku/i.test(model) ? "fast" : "main";
}

export function costCents(model: string, usage: { input: number; output: number; cacheRead?: number }): number {
  const p = PRICE_CENTS_PER_MTOK[tierOf(model)];
  const c = (usage.input * p.input + usage.output * p.output + (usage.cacheRead ?? 0) * p.cacheRead) / 1_000_000;
  return Math.round(c * 10_000) / 10_000;
}

/** ~4 characters per token; images ≈ 1600 tokens. */
export function estimateTokens(text: string, images = 0): number {
  return Math.ceil(text.length / 4) + images * 1600;
}

// ------------------------------------------------------------------ providers (wave 5, package A)

export type Provider = "anthropic" | "gemini";

/**
 * Gemini prices in cents per million tokens (= USD/MTok × 100, the budget counts 1 € ≈ 1 $ like the Claude table above).
 * Source: Social Assist `ai-pricing.ts` (aistudio.google.com/docs/pricing, fetched 2026-11-15, Standard paid tier;
 * gemini-3.8-flash at the higher 2027 rate so the limit never under-counts). Re-check on the day Gemini is switched on.
 */
export const GEMINI_PRICE_CENTS_PER_MTOK: Record<string, { input: number; textOutput: number; imageOutput: number }> = {
  "gemini-3.1-flash-lite-image": { input: 25, textOutput: 150, imageOutput: 3000 },
  "gemini-3.8-flash": { input: 150, textOutput: 750, imageOutput: 750 },
};
/** Unknown Gemini model: the most expensive known rate of every kind (an unknown model is never cheap). */
export const GEMINI_FALLBACK_PRICE = { input: 150, textOutput: 750, imageOutput: 3000 };
/** Reserve per generated image before the call and its cost when the provider reports no usage ($0.04, SA `IMAGE_FALLBACK_MICROS`). */
export const IMAGE_RESERVE_CENTS = 4;
/** Image ≈ 1290 output tokens at 1K resolution; used only for the worst-case estimate. */
const IMAGE_OUTPUT_TOKENS = 1290;
/** Audio input ≈ 32 tokens per second. */
export const AUDIO_TOKENS_PER_SECOND = 32;

export function geminiPrice(model: string) {
  return GEMINI_PRICE_CENTS_PER_MTOK[model] ?? GEMINI_FALLBACK_PRICE;
}

export type GeminiUsage = { input?: number; textOutput?: number; imageOutput?: number; thoughts?: number; output?: number };

const pos = (v: number | undefined) => (Number.isFinite(v) && (v as number) > 0 ? Math.floor(v as number) : 0);

/**
 * Cost of a Gemini call in cents. When the provider does not split output modalities, all output tokens of an image call
 * are priced as image output (worst case, SA rule). An image call without any usage costs IMAGE_RESERVE_CENTS per image.
 */
export function geminiCostCents(model: string, usage: GeminiUsage, opts: { images?: number; modality?: "text" | "image" | "audio" } = {}): number {
  const p = geminiPrice(model);
  const split = usage.imageOutput !== undefined || usage.textOutput !== undefined;
  const text = split ? pos(usage.textOutput) : opts.modality === "image" ? 0 : pos(usage.output);
  const image = split ? pos(usage.imageOutput) : opts.modality === "image" ? pos(usage.output) : 0;
  let c = (pos(usage.input) * p.input + (text + pos(usage.thoughts)) * p.textOutput + image * p.imageOutput) / 1_000_000;
  if (opts.modality === "image" && c === 0 && (opts.images ?? 0) > 0) c = (opts.images ?? 0) * IMAGE_RESERVE_CENTS;
  return Math.round(c * 10_000) / 10_000;
}

/** Worst case of a Gemini call (budget check and reservation before the call). */
export function estimateGeminiCents(model: string, o: { inputTokens: number; maxOutputTokens: number; modality: "text" | "image" | "audio"; images?: number; audioSeconds?: number }): number {
  const p = geminiPrice(model);
  const input = o.inputTokens + Math.ceil((o.audioSeconds ?? 0) * AUDIO_TOKENS_PER_SECOND);
  let c = (input * p.input + o.maxOutputTokens * p.textOutput) / 1_000_000;
  if (o.modality === "image") {
    const n = Math.max(1, o.images ?? 1);
    c += Math.max(n * IMAGE_RESERVE_CENTS, (n * IMAGE_OUTPUT_TOKENS * p.imageOutput) / 1_000_000);
  }
  return Math.round(c * 10_000) / 10_000;
}

/** Worst case of an Anthropic call: always the main (most expensive) tier, whatever the agent's tier. */
export function estimateAnthropicCents(inputTokens: number, maxOutputTokens: number): number {
  const w = PRICE_CENTS_PER_MTOK.main;
  return (inputTokens * w.input + maxOutputTokens * w.output) / 1_000_000;
}
