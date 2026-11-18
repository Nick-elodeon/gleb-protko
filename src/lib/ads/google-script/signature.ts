/** HMAC of the script request. The timestamp is part of the signed text (`<ts>.<raw body>`): a captured body cannot be replayed under a fresh timestamp. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { SKEW_SECONDS } from "./payload";

export const signIngest = (key: string, ts: number | string, body: string): string => `sha256=${createHmac("sha256", key).update(`${ts}.${body}`).digest("hex")}`;

export type SigCheck = { ok: true; sig: string } | { ok: false; reason: "missing" | "format" | "expired" | "bad" };
export function verifyIngest(key: string, o: { signature: string | null; timestamp: string | null; body: string; now?: Date }): SigCheck {
  const m = /^sha256=([0-9a-f]{64})$/u.exec((o.signature ?? "").trim().toLowerCase());
  if (!o.signature || !o.timestamp) return { ok: false, reason: "missing" };
  if (!m || !/^\d{9,13}$/u.test(o.timestamp.trim())) return { ok: false, reason: "format" };
  let ts = Number(o.timestamp.trim());
  if (ts > 1e11) ts = Math.floor(ts / 1000); // milliseconds are accepted too (Date.now() in the script)
  if (Math.abs((o.now ?? new Date()).getTime() / 1000 - ts) > SKEW_SECONDS) return { ok: false, reason: "expired" };
  const want = Buffer.from(signIngest(key, o.timestamp.trim(), o.body).slice(7), "hex");
  const got = Buffer.from(m[1], "hex");
  return want.length === got.length && timingSafeEqual(want, got) ? { ok: true, sig: m[1] } : { ok: false, reason: "bad" };
}
