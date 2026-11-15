/**
 * Gemini HTTP client (wave 5, package A). With `client.ts` the only module that talks to a model provider; only
 * `src/lib/ai/gateway.ts` imports it (test `tests/ai-providers.test.ts`). Nothing else may build requests to
 * generativelanguage.googleapis.com.
 *
 * - The key goes in the `x-goog-api-key` header, never in the URL (URLs end up in logs and error messages).
 * - Fixture client only under `NODE_ENV=test`; in tests without a fixture no request is made.
 * - Errors carry the HTTP status and the provider's short message, never the key or the request body.
 */
export type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };

export type GeminiRequest = {
  contents: { role: "user" | "model"; parts: GeminiPart[] }[];
  systemInstruction?: { parts: { text: string }[] };
  generationConfig: {
    maxOutputTokens?: number;
    temperature?: number;
    responseMimeType?: string;
    /** JSON Schema of the expected answer (structured output). */
    responseJsonSchema?: Record<string, unknown>;
    responseModalities?: ("TEXT" | "IMAGE")[];
  };
};

export type GeminiResponsePart = { text?: string; inlineData?: { mimeType?: string; data?: string }; thought?: boolean };
export type GeminiResponse = {
  candidates?: { content?: { parts?: GeminiResponsePart[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    candidatesTokensDetails?: { modality?: string; tokenCount?: number }[];
  };
  modelVersion?: string;
};

export interface GeminiClient {
  generateContent(model: string, req: GeminiRequest, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<GeminiResponse>;
}

const BASE = "https://generativelanguage.googleapis.com/v1beta";
/** Largest answer accepted (an image is base64 inside JSON). */
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024;

const isTest = () => process.env.NODE_ENV === "test";
const g = globalThis as unknown as { __gpGeminiFixture?: GeminiClient | null };

export class GeminiHttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
    this.name = "GeminiHttpError";
  }
}

/** Real client for a key. Never used under `NODE_ENV=test`. */
export function geminiClient(apiKey: string): GeminiClient {
  if (isTest()) {
    const f = g.__gpGeminiFixture;
    if (!f) throw new Error("В тестах нет фикстурного клиента Gemini (setGeminiFixture) — сетевой вызов запрещён.");
    return f;
  }
  return {
    async generateContent(model, req, opts) {
      if (!/^[a-z0-9][a-z0-9.\-]{1,80}$/i.test(model)) throw new Error("Неверное имя модели Gemini.");
      const res = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify(req),
        signal: opts.signal,
        redirect: "error",
      });
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_RESPONSE_BYTES) throw new GeminiHttpError(res.status, "Ответ Gemini слишком большой.");
      const text = await res.text();
      if (text.length > MAX_RESPONSE_BYTES) throw new GeminiHttpError(res.status, "Ответ Gemini слишком большой.");
      if (!res.ok) {
        let msg = `Gemini ответил ${res.status}`;
        try {
          const j = JSON.parse(text) as { error?: { status?: string; message?: string } };
          if (j.error?.status) msg += ` ${j.error.status}`;
          if (j.error?.message) msg += `: ${j.error.message.replace(/AIza[0-9A-Za-z_-]{20,}/g, "…").slice(0, 200)}`;
        } catch { /* not JSON */ }
        throw new GeminiHttpError(res.status, msg);
      }
      return JSON.parse(text) as GeminiResponse;
    },
  };
}

/** Tests only: install a fake Gemini. Throws outside `NODE_ENV=test`. */
export function setGeminiFixture(client: GeminiClient | null): void {
  if (!isTest()) throw new Error("Фикстурный клиент Gemini доступен только при NODE_ENV=test.");
  g.__gpGeminiFixture = client;
}
