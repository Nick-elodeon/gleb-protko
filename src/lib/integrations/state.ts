/**
 * Signed OAuth `state` (M0-2; moved from `content/publish/oauth.ts`, which re-exports it for Meta/Threads). HMAC from
 * AUTH_SECRET, TTL 15 minutes, a nonce that must match the cookie (`timingSafeEqual`). Generic over the provider kind so
 * Google (and the next providers) use the same helper. The key derivation is unchanged: states issued before the move verify.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "@/lib/env";
import type { Business } from "@/lib/db/schema";

export const STATE_TTL_MS = 15 * 60_000;

/** HMAC key of the state (also used for Meta's data-deletion confirmation code). */
export const stateKey = () => createHmac("sha256", env().AUTH_SECRET).update("gp-oauth-state-v1").digest();
const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export type SignedState<K extends string = string> = { u: string; b: Business; k: K; n: string; exp: number };

export function signState<K extends string>(s: Omit<SignedState<K>, "exp" | "n"> & { n?: string; now?: number }): { state: string; nonce: string } {
  const nonce = s.n ?? randomBytes(16).toString("hex");
  const body = b64(JSON.stringify({ u: s.u, b: s.b, k: s.k, n: nonce, exp: (s.now ?? Date.now()) + STATE_TTL_MS } satisfies SignedState<K>));
  return { state: `${body}.${b64(createHmac("sha256", stateKey()).update(body).digest())}`, nonce };
}

export function verifyState<K extends string = string>(state: string, nonce: string | undefined, now = Date.now()): SignedState<K> | null {
  const [body, sig] = state.split(".");
  if (!body || !sig || !nonce) return null;
  const good = createHmac("sha256", stateKey()).update(body).digest();
  const got = Buffer.from(sig, "base64url");
  if (got.length !== good.length || !timingSafeEqual(got, good)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as SignedState<K>;
    const a = Buffer.from(s.n), b = Buffer.from(nonce);
    if (a.length !== b.length || !timingSafeEqual(a, b) || s.exp < now) return null;
    return s;
  } catch { return null; }
}
