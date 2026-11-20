/** Guards of the voice webhook (S6): the secret (with rotation) and the rate limit. Pure helpers: the route only calls them. */
import { createHash, timingSafeEqual } from "node:crypto";
import { env } from "./env";
import { clearRate, hitRate } from "./links/rate-limit";

export const MAX_PER_MINUTE = 30;
const RATE_KEY = "assistant:voice";
/** Скользящая минута в базе (`rate_limits`): один счётчик на все процессы и перезапуски. `true` — лимит исчерпан, вызов считается и отклоняется. */
export async function rateLimited(now = new Date()): Promise<boolean> {
  return !(await hitRate(RATE_KEY, { max: MAX_PER_MINUTE, windowMs: 60_000 }, now)).ok;
}
export const resetRateLimit = () => clearRate(RATE_KEY);

const digest = (v: string) => createHash("sha256").update(v).digest();
export function authorized(req: Request) {
  const secrets = (env().ASSISTANT_TOOL_SECRET ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  const got = req.headers.get("x-assistant-secret") ?? "";
  if (!secrets.length) return false;
  // Hash both sides: equal-length buffers regardless of input bytes (no RangeError on non-ASCII); every secret is compared (no early exit).
  return secrets.map((x) => timingSafeEqual(digest(got), digest(x))).reduce((a, b) => a || b, false);
}

