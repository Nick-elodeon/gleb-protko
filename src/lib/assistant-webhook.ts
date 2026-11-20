/** Guards of the voice webhook (S6): the secret (with rotation) and the rate limit. Pure helpers: the route only calls them. */
import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "./env";

export const MAX_PER_MINUTE = 30;
const hits: number[] = [];
/** A sliding window of the last minute; one process (the webhook is one route of the web app). */
export function rateLimited(now = Date.now()): boolean {
  while (hits.length && hits[0] <= now - 60_000) hits.shift();
  if (hits.length >= MAX_PER_MINUTE) return true;
  hits.push(now);
  return false;
}
export const resetRateLimit = () => { hits.length = 0; };

const digest = (v: string) => createHash("sha256").update(v).digest();
export function authorized(req: Request) {
  const secrets = (env().ASSISTANT_TOOL_SECRET ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const got = req.headers.get("x-assistant-secret") ?? "";
  if (!secrets.length) return false;
  // Hash both sides: equal-length buffers regardless of input bytes (no RangeError on non-ASCII); every secret is compared (no early exit).
  return secrets.map((x) => timingSafeEqual(digest(got), digest(x))).reduce((a, b) => a || b, false);
}

