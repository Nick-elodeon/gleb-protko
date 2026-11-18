/**
 * Secret scrubbing for everything that can reach a log, an audit row, an event, a notification, a post_event or a client
 * response (M0-2; moved from `content/publish/redact.ts`, which re-exports it). Tokens of external providers are C4: they
 * live only encrypted (`social_connections.token_cipher`, `integration_credentials.secret_cipher`).
 *
 * Covered: Meta (`EAA…`, `IGAA…`, Threads), Google (`ya29.` access tokens, `1//` refresh tokens, `AIza…` API keys, service
 * account `"private_key"` and PEM blocks), `Bearer …`, secrets in query strings (`access_token=`, `refresh_token=`,
 * `client_secret=`, `code=`, `key=`…) and in JSON (`"refresh_token": "…"`, `"access_token"`, `"client_secret"`,
 * `"private_key"`, `"developer_token"`…).
 */
const MASK = "[скрыто]";

/** `name=value` in URLs, form bodies and messages. */
const QUERY = /\b(access_token|client_secret|fb_exchange_token|th_exchange_token|ig_refresh_token|th_refresh_token|input_token|code|refresh_token|id_token|developer_token|api_key|key|token)=([^&\s"'<>]+)/gi;
/** `"name": "value"` in JSON (also with escaped quotes inside a JSON string). */
const JSON_FIELD = /\b(access_token|client_secret|token|refresh_token|id_token|private_key|private_key_id|developer_token|api_key|secret)(\\?")\s*:\s*\\?"((?:[^"\\]|\\.)*?)\\?"/gi;
const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g;
const META = /\b(?:EAA|IGAA|IGQ|THAA|THQ)[A-Za-z0-9_-]{16,}/g;
const GOOGLE_ACCESS = /\bya29\.[A-Za-z0-9._-]{10,}/g;
const GOOGLE_REFRESH = /(^|[^A-Za-z0-9/])1\/\/[A-Za-z0-9._-]{10,}/g;
const GOOGLE_API_KEY = /\bAIza[0-9A-Za-z_-]{30,}/g;
/** Critic P1-20: a Telegram bot token (also inside `api.telegram.org/bot<token>/…` URLs). */
const TELEGRAM_BOT = /(?<![0-9])\d{6,12}:[A-Za-z0-9_-]{30,}/g;
/** HTTP Basic credentials (the SERP provider login:password, base64). */
const BASIC = /\bBasic\s+[A-Za-z0-9+/=]{8,}/g;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi;

/** Remove secrets from a text. `known` are exact secrets (the token being used) that must never appear. */
export function redact(text: string, known: readonly (string | null | undefined)[] = []): string {
  let out = String(text ?? "");
  for (const k of known) if (k && k.length >= 6) out = out.split(k).join(MASK);
  out = out.replace(PEM, MASK);
  out = out.replace(QUERY, (_m, key: string) => `${key}=${MASK}`);
  out = out.replace(JSON_FIELD, (_m, key: string, q: string) => `${key}${q}:${q}${MASK}${q}`);
  out = out.replace(META, MASK).replace(GOOGLE_ACCESS, MASK).replace(GOOGLE_API_KEY, MASK);
  out = out.replace(GOOGLE_REFRESH, (_m, pre: string) => `${pre}${MASK}`);
  out = out.replace(BASIC, `Basic ${MASK}`).replace(BEARER, `Bearer ${MASK}`).replace(TELEGRAM_BOT, MASK);
  return out;
}

/** Message of any error, scrubbed and shortened for storing and showing. */
export function safeMessage(e: unknown, known: readonly (string | null | undefined)[] = [], max = 400): string {
  const m = e instanceof Error ? e.message : String(e);
  return redact(m, known).replace(/\s+/g, " ").trim().slice(0, max);
}

/** Error with a scrubbed message (wrap any external-API error before it reaches `error` columns, logs or notifications). */
export function redactError(e: unknown, known: readonly (string | null | undefined)[] = [], prefix = ""): Error {
  const m = e instanceof Error ? e.message : String(e);
  return new Error(`${prefix}${redact(m, known)}`);
}
