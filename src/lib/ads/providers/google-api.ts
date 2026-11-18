/**
 * Google Ads REST transport (M2-1/M2-2). READ ONLY: this file has `searchStream`, `listAccessibleCustomers` and the Keyword Planning
 * calls; there is no `mutate` anywhere in M2 (a test greps for it). One `searchStream` = one operation of the daily budget
 * (`GoogleOps`), also a failed call. Quotas, retries and errors are explained in Russian (`integrations/google/errors`).
 * The version comes from `GOOGLE_ADS_API_VERSION`. Hosts are constants; tokens are only in headers and always scrubbed.
 */
import { env } from "@/lib/env";
import { jsonCall } from "@/lib/integrations/http";
import { adsHeaders, digits } from "@/lib/integrations/google/auth";
import { DAILY_QUOTA_CODES, fromHttp, GoogleAdsError, GoogleQuotaStop, QUOTA_CODES } from "@/lib/integrations/google/errors";
import type { ProviderCtx } from "./types";

export const adsBase = () => `https://googleads.googleapis.com/${env().GOOGLE_ADS_API_VERSION}`;

export const EXPLORER_OPS_LIMIT = 2_880;
export const BASIC_OPS_LIMIT = 15_000;
export type GoogleTier = "explorer" | "basic";
export const opsLimitFor = (tier: string | null | undefined): number => (tier === "basic" ? BASIC_OPS_LIMIT : EXPLORER_OPS_LIMIT);

export type OpsOpts = { limit?: number; usedToday?: number; sleep?: (ms: number) => Promise<void>; backoffBaseMs?: number; maxRetries?: number };

/** Counter of operations for one run; stops BEFORE a call that would pass the daily limit. Same shape as `BucThrottle` for the sync. */
export class GoogleOps {
  ops = 0; errors = 0; maxPct = 0; delays = 0;
  private limit: number; private used: number; private sleep: (ms: number) => Promise<void>; private base: number; private retries: number;
  constructor(o: OpsOpts = {}) {
    this.limit = o.limit ?? EXPLORER_OPS_LIMIT; this.used = o.usedToday ?? 0;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.base = o.backoffBaseMs ?? 2_000; this.retries = o.maxRetries ?? 3;
  }
  get total() { return this.used + this.ops; }
  async run<T>(fn: () => Promise<{ data: T; headers: Headers }>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (this.total >= this.limit) throw new GoogleQuotaStop(this.total, this.limit);
      this.ops++;
      this.maxPct = Math.max(this.maxPct, Math.round((this.total / this.limit) * 1000) / 10);
      try { return (await fn()).data; } catch (e) {
        this.errors++;
        const g = fromHttp(e);
        const quota = (g.code && QUOTA_CODES.has(g.code)) || g.status === 429;
        // the DAILY quota is spent: a retry only burns another operation and fails again — stop until the next Pacific day
        if (g.code && DAILY_QUOTA_CODES.has(g.code)) throw new GoogleQuotaStop(this.total, this.limit);
        if (g.transient && attempt < this.retries) { this.delays++; await this.sleep(this.base * 2 ** attempt); continue; }
        if (quota) throw new GoogleQuotaStop(this.total, this.limit);
        throw g;
      }
    }
  }
}

export type GRow = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const hdr = (ctx: Pick<ProviderCtx, "token" | "google">) => adsHeaders(ctx.token, { loginCustomerId: ctx.google?.loginCustomerId, developerToken: ctx.google?.developerToken });
const secrets = (ctx: Pick<ProviderCtx, "token" | "google">) => [ctx.token, ctx.google?.developerToken ?? null];

type Throttle = ProviderCtx["throttle"];
async function call<T>(thr: Throttle, ctx: Pick<ProviderCtx, "token" | "google">, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  return thr.run(async () => ({
    data: await jsonCall<T>({ method, url: `${adsBase()}/${path}`, headers: hdr(ctx), body, secrets: secrets(ctx), timeoutMs: 60_000 }),
    headers: new Headers(),
  }));
}

/** One GAQL query over `searchStream` (all batches flattened). */
export async function gaql(ctx: ProviderCtx, query: string): Promise<GRow[]> {
  const r = await call<{ results?: GRow[] }[] | { results?: GRow[] }>(ctx.throttle, ctx, "POST", `customers/${digits(ctx.account.externalId)}/googleAds:searchStream`, { query });
  return (Array.isArray(r) ? r : [r]).flatMap((b) => b.results ?? []);
}

/** `customers:listAccessibleCustomers` → customer ids the credential can reach directly. */
export async function listAccessibleCustomers(thr: Throttle, ctx: Pick<ProviderCtx, "token" | "google">): Promise<string[]> {
  const r = await call<{ resourceNames?: string[] }>(thr, ctx, "GET", "customers:listAccessibleCustomers");
  return (r.resourceNames ?? []).map((n) => digits(n.replace(/^customers\//, ""))).filter((x) => x.length >= 6);
}

/** GAQL for a customer that is not the context account (the connection step walks several). */
export async function gaqlFor(thr: Throttle, base: Pick<ProviderCtx, "token" | "google">, customerId: string, query: string, loginCustomerId?: string | null): Promise<GRow[]> {
  const ctx = { ...base, google: { ...(base.google ?? {}), loginCustomerId: loginCustomerId === undefined ? base.google?.loginCustomerId : loginCustomerId } };
  const r = await call<{ results?: GRow[] }[] | { results?: GRow[] }>(thr, ctx, "POST", `customers/${digits(customerId)}/googleAds:searchStream`, { query });
  return (Array.isArray(r) ? r : [r]).flatMap((b) => b.results ?? []);
}

/** Keyword Planning (D): `customers/{id}:generateKeywordHistoricalMetrics` / `:generateKeywordIdeas`. Both are read-only calls. */
export async function planner<T>(ctx: ProviderCtx, method: "generateKeywordHistoricalMetrics" | "generateKeywordIdeas", body: unknown): Promise<T> {
  return call<T>(ctx.throttle, ctx, "POST", `customers/${digits(ctx.account.externalId)}:${method}`, body);
}

export { GoogleAdsError };
