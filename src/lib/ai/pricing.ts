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
