/**
 * Secret scrubbing for everything that can reach a log, an audit row, an event, a notification, a post_event or a client
 * response. Tokens of social networks are C4: they live only encrypted in `social_connections.token_cipher`.
 */
const PATTERNS: RegExp[] = [
  /\b(access_token|client_secret|fb_exchange_token|th_exchange_token|ig_refresh_token|th_refresh_token|input_token|code|refresh_token)=([^&\s"'<>]+)/gi,
  /\b(access_token|client_secret|token)"\s*:\s*"([^"]+)"/gi,
  /\b(?:EAA|IGAA|IGQ|THAA|THQ)[A-Za-z0-9_-]{16,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
];

/** Remove tokens from a text. `known` are exact secrets (the token being used) that must never appear. */
export function redact(text: string, known: readonly (string | null | undefined)[] = []): string {
  let out = String(text ?? "");
  for (const k of known) if (k && k.length >= 6) out = out.split(k).join("[скрыто]");
  out = out.replace(PATTERNS[0], (_m, key: string) => `${key}=[скрыто]`);
  out = out.replace(PATTERNS[1], (_m, key: string) => `${key}":"[скрыто]"`);
  out = out.replace(PATTERNS[2], "[скрыто]").replace(PATTERNS[3], "Bearer [скрыто]");
  return out;
}

/** Message of any error, scrubbed and shortened for storing and showing. */
export function safeMessage(e: unknown, known: readonly (string | null | undefined)[] = [], max = 400): string {
  const m = e instanceof Error ? e.message : String(e);
  return redact(m, known).replace(/\s+/g, " ").trim().slice(0, max);
}
