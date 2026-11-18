/**
 * Business Use Case throttling of the Marketing API (MARKETING-PLAN B.5, 02 §2.3). Meta reports its load in the headers
 * `X-Business-Use-Case` (JSON by business id), `X-Ad-Account-Usage` and `X-FB-Ads-Insights-Throttle`. Policy:
 *   below 75 %      full speed;
 *   75 % … 95 %     slow down (delay grows with the load);
 *   95 % and more   stop the run (`ThrottleStop`): the job is re-queued after `retryAfterSec`;
 *   error codes 4, 17, 32, 613, 80000–80014, 1504022 (rate limits): exponential backoff, then stop. Never a blind retry loop.
 * `sleep` is injectable so tests run instantly.
 */
import { MetaApiError } from "@/lib/integrations/http";

export const SOFT_PCT = 75;
export const HARD_PCT = 95;

export type Usage = { pct: number; regainSec: number; tier: string | null };

function json(h: Headers | null | undefined, name: string): unknown {
  const v = h?.get(name);
  if (!v) return null;
  try { return JSON.parse(v); } catch { return null; }
}

export function parseUsage(h: Headers | null | undefined): Usage {
  let pct = 0, regain = 0, tier: string | null = null;
  const buc = (json(h, "x-business-use-case-usage") ?? json(h, "x-business-use-case")) as Record<string, { call_count?: number; total_cputime?: number; total_time?: number; estimated_time_to_regain_access?: number; ads_api_access_tier?: string }[]> | null;
  if (buc && typeof buc === "object") {
    for (const list of Object.values(buc)) for (const e of Array.isArray(list) ? list : []) {
      pct = Math.max(pct, Number(e.call_count) || 0, Number(e.total_cputime) || 0, Number(e.total_time) || 0);
      regain = Math.max(regain, (Number(e.estimated_time_to_regain_access) || 0) * 60); // minutes → seconds
      tier = e.ads_api_access_tier ?? tier;
    }
  }
  for (const name of ["x-ad-account-usage", "x-fb-ads-insights-throttle"]) {
    const a = json(h, name) as { acc_id_util_pct?: number; app_id_util_pct?: number; reset_time_duration?: number; ads_api_access_tier?: string } | null;
    if (a && typeof a === "object") {
      pct = Math.max(pct, Number(a.acc_id_util_pct) || 0, Number(a.app_id_util_pct) || 0);
      regain = Math.max(regain, Number(a.reset_time_duration) || 0);
      tier = a.ads_api_access_tier ?? tier;
    }
  }
  return { pct, regainSec: Math.round(regain), tier };
}

/** The run must stop now; the caller re-queues it. */
export class ThrottleStop extends Error {
  constructor(public retryAfterSec: number, public pct: number) {
    super(`Meta: лимит запросов (${Math.round(pct)} %), продолжим через ${Math.ceil(retryAfterSec / 60)} мин.`);
    this.name = "ThrottleStop";
  }
}

const RATE_CODES = new Set([4, 17, 32, 613, 1504022]);
export const isRateLimitError = (e: unknown): boolean =>
  e instanceof MetaApiError && ((e.code !== undefined && (RATE_CODES.has(e.code) || (e.code >= 80000 && e.code <= 80014))) || e.status === 429);
/** Invalid / expired token (190) or its subcodes. */
export const isAuthError = (e: unknown): boolean => e instanceof MetaApiError && e.code === 190;
/** Insights asked for too much in one call (code 100 / subcode 1487534): ask for less. */
export const isTooMuchData = (e: unknown): boolean => e instanceof MetaApiError && e.code === 100 && e.subcode === 1487534;

/** Delay in ms for a load between SOFT and HARD (2 s … 30 s, linear). */
export function delayForPct(pct: number): number {
  if (pct < SOFT_PCT) return 0;
  const k = Math.min(1, (pct - SOFT_PCT) / (HARD_PCT - SOFT_PCT));
  return Math.round(2_000 + k * 28_000);
}

export type ThrottleOpts = { sleep?: (ms: number) => Promise<void>; backoffBaseMs?: number; maxRetries?: number };

export class BucThrottle {
  ops = 0; errors = 0; maxPct = 0; delays = 0;
  private sleep: (ms: number) => Promise<void>;
  private base: number; private retries: number;
  constructor(o: ThrottleOpts = {}) {
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.base = o.backoffBaseMs ?? 5_000;
    this.retries = o.maxRetries ?? 3;
  }
  /** After a successful call: slow down or stop by the reported load. */
  async afterCall(h: Headers | null | undefined): Promise<Usage> {
    this.ops++;
    const u = parseUsage(h);
    this.maxPct = Math.max(this.maxPct, u.pct);
    if (u.pct >= HARD_PCT) throw new ThrottleStop(Math.max(u.regainSec, 300), u.pct);
    const d = delayForPct(u.pct);
    if (d > 0) { this.delays++; await this.sleep(d); }
    return u;
  }
  /** One call with backoff on rate-limit / transient errors. Other errors pass through. */
  async run<T>(fn: () => Promise<{ data: T; headers: Headers }>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await fn();
        await this.afterCall(r.headers);
        return r.data;
      } catch (e) {
        if (e instanceof ThrottleStop) throw e;
        this.errors++;
        if (e instanceof MetaApiError) {
          const e2 = e;
          const u = parseUsage(e2.headers);
          this.maxPct = Math.max(this.maxPct, u.pct);
          const limited = isRateLimitError(e2);
          if ((limited || (e2.transient && !isAuthError(e2))) && attempt < this.retries) {
            const wait = this.base * 2 ** attempt;
            this.delays++;
            await this.sleep(wait);
            continue;
          }
          if (limited) throw new ThrottleStop(Math.max(u.regainSec, 600), Math.max(u.pct, 100));
        }
        throw e;
      }
    }
  }
}
