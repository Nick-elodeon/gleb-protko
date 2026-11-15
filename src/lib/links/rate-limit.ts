/**
 * Sliding-window rate limits in Postgres (`rate_limits`, SPEC §4.9). Works across processes (web + worker) and restarts.
 *
 * The window is split into 10 buckets; a hit increments the current bucket, the count is the sum of buckets younger than
 * the window. Keys: `<route>:<ipHash>` for public POSTs, `login:ip:<ipHash>`, `login:acct:<email>|<ipHash>`, `totp:<userId>`.
 *
 *   const r = await hitRate(`pub:f:${ip}`, { max: 10, windowMs: 10 * 60_000 }); if (!r.ok) → 429 (tooManyText(r.retryAfterSec))
 */
import { and, eq, gt, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { createHash } from "node:crypto";
import { env } from "../env";
import { tooManyText } from "./gone";

export type RateRule = { max: number; windowMs: number };
export type RateResult = { ok: boolean; count: number; remaining: number; retryAfterSec: number };

/** 429 with a Russian text; `route()` turns it into JSON `{error}`. */
export class RateLimited extends Error {
  httpStatus = 429;
  constructor(public retryAfterSec: number) {
    super(tooManyText(retryAfterSec));
  }
}

const bucketMs = (r: RateRule) => Math.max(1000, Math.floor(r.windowMs / 10));

async function windowState(key: string, rule: RateRule, now: Date): Promise<{ count: number; oldest: Date | null }> {
  const since = new Date(now.getTime() - rule.windowMs);
  const [row] = await db().select({
    count: sql<number>`coalesce(sum(${schema.rateLimits.count}), 0)::int`,
    oldest: sql<Date | null>`min(${schema.rateLimits.windowStart})`,
  }).from(schema.rateLimits).where(and(eq(schema.rateLimits.key, key), gt(schema.rateLimits.windowStart, since)));
  return { count: Number(row?.count ?? 0), oldest: row?.oldest ? new Date(row.oldest) : null };
}

const retryAfter = (oldest: Date | null, rule: RateRule, now: Date) =>
  Math.max(1, Math.ceil(((oldest ? oldest.getTime() : now.getTime()) + rule.windowMs + bucketMs(rule) - now.getTime()) / 1000));

/** Count one hit and tell whether it is within the limit (the hit that crosses the limit is already refused). */
export async function hitRate(key: string, rule: RateRule, now = new Date()): Promise<RateResult> {
  const b = bucketMs(rule);
  const start = new Date(Math.floor(now.getTime() / b) * b);
  await db().insert(schema.rateLimits).values({ key, windowStart: start, count: 1 })
    .onConflictDoUpdate({ target: [schema.rateLimits.key, schema.rateLimits.windowStart], set: { count: sql`${schema.rateLimits.count} + 1` } });
  if (Math.random() < 0.02) void sweepRates(now).catch(() => {});
  const { count, oldest } = await windowState(key, rule, now);
  const ok = count <= rule.max;
  return { ok, count, remaining: Math.max(0, rule.max - count), retryAfterSec: ok ? 0 : retryAfter(oldest, rule, now) };
}

/** Look without counting: `ok=false` when the limit is already reached (used for «count failures only» flows). */
export async function peekRate(key: string, rule: RateRule, now = new Date()): Promise<RateResult> {
  const { count, oldest } = await windowState(key, rule, now);
  const ok = count < rule.max;
  return { ok, count, remaining: Math.max(0, rule.max - count), retryAfterSec: ok ? 0 : retryAfter(oldest, rule, now) };
}

/** Throw `RateLimited` (429) when over the limit. */
export async function enforceRate(key: string, rule: RateRule, now = new Date()): Promise<void> {
  const r = await hitRate(key, rule, now);
  if (!r.ok) throw new RateLimited(r.retryAfterSec);
}

export async function clearRate(key: string): Promise<void> {
  await db().delete(schema.rateLimits).where(eq(schema.rateLimits.key, key));
}

/** Drop buckets older than a day (longest window in use is 1 hour). */
export async function sweepRates(now = new Date()): Promise<number> {
  const rows = await db().delete(schema.rateLimits).where(lt(schema.rateLimits.windowStart, new Date(now.getTime() - 86_400_000))).returning({ k: schema.rateLimits.key });
  return rows.length;
}

/** Client IP (first X-Forwarded-For hop set by Caddy / Railway). */
export function clientIp(req: Request): string {
  const xf = req.headers.get("x-forwarded-for");
  return (xf ? xf.split(",")[0].trim() : "") || req.headers.get("x-real-ip")?.trim() || "local";
}

/** Pseudonymous IP for keys and audit (`audit_log.ip_hash`): the raw address is never stored. */
export function ipHash(req: Request): string {
  return createHash("sha256").update(`ip:${env().AUTH_SECRET}:${clientIp(req)}`).digest("hex").slice(0, 24);
}
