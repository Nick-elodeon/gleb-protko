// Per-model price table for the inbox AI gate (IX4 S0). Money is tracked in USD micros (1 USD = 1_000_000).
// A model that is not in this table, or whose price is not verified, is BLOCKED by the gate: no price,
// no call. Prices change; re-verify against the source before enabling AI (IX4 S11) and on every model change.
//
// Source: https://platform.claude.com/docs/en/about-claude/pricing (fetched 2026-11-14), cross-checked with
// the claude-api skill model table (cached 2026-11-03). First-party Claude API, global routing
// (inference_geo 'us' would cost 1.1x and is not used), no Batch API, no fast mode.

/** Price per token in nano-USD (= USD per 1000 MTok, i.e. "$/MTok × 1000"); integers keep the math exact. */
export type TokenRates = { input: number; cacheWrite5m: number; cacheWrite1h: number; cacheRead: number; output: number };
export type ModelPrice = {
  model: string;
  /** false = not confirmed from the official source: the gate refuses the model. */
  verified: boolean;
  standard: TokenRates;
  /** Prompt-length tier (Haiku 5.5: a prompt over 100K tokens pays the higher rates for the whole request). */
  longContext?: { overPromptTokens: number; rates: TokenRates };
};

const rates = (input: number, cacheWrite5m: number, cacheWrite1h: number, cacheRead: number, output: number): TokenRates =>
  // $/MTok → nano-USD per token. Rounded once here; every listed price is a multiple of $0.001/MTok.
  ({ input: Math.round(input * 1000), cacheWrite5m: Math.round(cacheWrite5m * 1000), cacheWrite1h: Math.round(cacheWrite1h * 1000), cacheRead: Math.round(cacheRead * 1000), output: Math.round(output * 1000) });

export const INBOX_AI_PRICING_SOURCE = { url: 'https://platform.claude.com/docs/en/about-claude/pricing', checkedOn: '2026-11-14' } as const;

export const INBOX_AI_PRICES: Readonly<Record<string, ModelPrice>> = Object.freeze({
  //                                       input   5m write  1h write  cache hit  output   ($ per MTok)
  'claude-haiku-5-5': { model: 'claude-haiku-5-5', verified: true, standard: rates(0.10, 0.125, 0.20, 0.01, 0.50),
    longContext: { overPromptTokens: 100_000, rates: rates(0.50, 0.625, 1.00, 0.05, 2.50) } },
  'claude-sonnet-5-5': { model: 'claude-sonnet-5-5', verified: true, standard: rates(2.00, 2.50, 4.00, 0.10, 10.00) },
  'claude-opus-5-5': { model: 'claude-opus-5-5', verified: true, standard: rates(4.00, 5.00, 8.00, 0.20, 20.00) },
});

/** Hard per-call ceilings shared by the gate (reservation) and the provider (request). */
/** Adaptive thinking (on by default on Haiku 5.5) counts against max_tokens: 1200 truncated 6/30 eval answers (2026-11-14). */
export const INBOX_AI_MAX_OUTPUT_TOKENS = 4000;
export const INBOX_AI_MAX_INPUT_TOKENS = 32_000;
/** Pessimistic pre-call estimate (Cyrillic/Latvian tokenise densely): 2 characters per token. */
export const estimateInputTokens = (characters: number) => Math.ceil(Math.max(0, characters) / 2);

export function modelPrice(model: string | null | undefined): ModelPrice | null {
  if (!model || !Object.prototype.hasOwnProperty.call(INBOX_AI_PRICES, model)) return null;
  return INBOX_AI_PRICES[model];
}
/** True only for a known model with a verified price. Everything else is refused before any network call. */
export const isPricedModel = (model: string | null | undefined) => modelPrice(model)?.verified === true;

export type AiTokenUsage = {
  inputTokens: number; outputTokens: number;
  cacheReadTokens?: number;
  /** Split cache writes when the API reports them (usage.cache_creation.ephemeral_5m/1h_input_tokens). */
  cacheWrite5mTokens?: number; cacheWrite1hTokens?: number;
  /** Unsplit cache writes (usage.cache_creation_input_tokens without a breakdown): priced at the 1h rate (upper bound). */
  cacheWriteTokens?: number;
};
export class UnpricedModelError extends Error { constructor(public model: string) { super('UNPRICED_MODEL'); } }

const count = (value: number | undefined) => (Number.isFinite(value) && (value as number) > 0 ? Math.floor(value as number) : 0);

/** Cost of one request in USD micros, rounded UP (the gate never under-counts). Throws for an unpriced model. */
export function costMicros(model: string, usage: AiTokenUsage): number {
  const price = modelPrice(model);
  if (!price || !price.verified) throw new UnpricedModelError(model);
  const input = count(usage.inputTokens), output = count(usage.outputTokens), read = count(usage.cacheReadTokens);
  const write5m = count(usage.cacheWrite5mTokens), write1h = count(usage.cacheWrite1hTokens) + count(usage.cacheWriteTokens);
  const promptTokens = input + read + write5m + write1h;
  const tier = price.longContext && promptTokens > price.longContext.overPromptTokens ? price.longContext.rates : price.standard;
  const nano = input * tier.input + output * tier.output + read * tier.cacheRead + write5m * tier.cacheWrite5m + write1h * tier.cacheWrite1h;
  return Math.ceil(nano / 1000);
}

/**
 * Worst-case cost of one call within the hard ceilings; reserved against the money ceiling before the call.
 * The prompt is sent with cache_control, so every input token may be billed as a cache write (5m 1.25×, and
 * costMicros prices an unsplit write at the 1h rate). The reservation takes the most expensive way the whole
 * input can be billed, so the settled cost never exceeds it (IXE L3).
 */
export const reservationMicros = (model: string) => Math.max(
  costMicros(model, { inputTokens: INBOX_AI_MAX_INPUT_TOKENS, outputTokens: INBOX_AI_MAX_OUTPUT_TOKENS }),
  costMicros(model, { inputTokens: 0, cacheWrite5mTokens: INBOX_AI_MAX_INPUT_TOKENS, outputTokens: INBOX_AI_MAX_OUTPUT_TOKENS }),
  costMicros(model, { inputTokens: 0, cacheWrite1hTokens: INBOX_AI_MAX_INPUT_TOKENS, outputTokens: INBOX_AI_MAX_OUTPUT_TOKENS }),
);

/** USD micros → display string, e.g. 1_234_567 → "$1.23". */
export const formatUsdMicros = (micros: number) => `$${(Math.max(0, micros) / 1_000_000).toFixed(2)}`;
