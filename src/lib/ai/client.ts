/**
 * The only module allowed to import `@anthropic-ai/sdk` (SPEC §9.4, privacy R1; test `tests/ai-gateway.test.ts`).
 * Nothing outside `src/lib/ai/gateway.ts` calls `modelClient()` directly: every model call goes through the gateway,
 * which writes an `ai_runs` row before the request.
 *
 * Fixture client: only when `NODE_ENV === "test"`. In tests without a fixture no network request is ever made.
 */
import Anthropic from "@anthropic-ai/sdk";

export type AiMessage = Anthropic.Message;
export type AiMessageParam = Anthropic.MessageParam;
export type AiTool = Anthropic.Tool;
export type AiToolResultBlockParam = Anthropic.ToolResultBlockParam;
export type AiContentBlockParam = Anthropic.ContentBlockParam;
export type AiCreateParams = Anthropic.MessageCreateParamsNonStreaming;

/** The subset of the SDK the gateway uses. */
export interface ModelClient {
  create(params: AiCreateParams, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<AiMessage>;
}

const isTest = () => process.env.NODE_ENV === "test";

const g = globalThis as unknown as { __gpAiClient?: { key: string; client: ModelClient }; __gpAiFixture?: ModelClient | null };

/** Real client for a key (cached per key). Never used under `NODE_ENV=test`. */
export function modelClient(apiKey: string): ModelClient {
  if (isTest()) {
    const f = g.__gpAiFixture;
    if (!f) throw new Error("В тестах нет фикстурного клиента ИИ (setFixtureClient) — сетевой вызов запрещён.");
    return f;
  }
  if (g.__gpAiClient?.key === apiKey) return g.__gpAiClient.client;
  const sdk = new Anthropic({ apiKey, maxRetries: 1 });
  const client: ModelClient = {
    create: (params, opts) => sdk.messages.create(params, { timeout: opts.timeoutMs, signal: opts.signal }),
  };
  g.__gpAiClient = { key: apiKey, client };
  return client;
}

/** Tests only: install a fake model. Throws outside `NODE_ENV=test`. */
export function setFixtureClient(client: ModelClient | null): void {
  if (!isTest()) throw new Error("Фикстурный клиент ИИ доступен только при NODE_ENV=test.");
  g.__gpAiFixture = client;
}

/** Drop the cached real client (after the key changes). */
export function resetModelClient(): void {
  g.__gpAiClient = undefined;
}
