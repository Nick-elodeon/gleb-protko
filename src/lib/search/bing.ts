/**
 * Bing Webmaster keyword API (optional second source, port of Social Assist `bing-keywords.ts` + `bing-webmaster-client.ts`): GetKeywordStats
 * and GetRelatedKeywords for country LV. The numbers are Bing IMPRESSIONS of a phrase over 90 days, not Google-style searches: the screen
 * labels them «Bing» and never adds them to Google's. The key sits in the URL (Bing's rule), so it is scrubbed from every error and never logged.
 */
import { env } from "@/lib/env";
import { IntegrationHttpError, jsonCall } from "@/lib/integrations/http";

export type BingErrorCode = "NOT_CONFIGURED" | "AUTH_FAILED" | "QUOTA" | "UNAVAILABLE" | "BAD_REQUEST";
export class BingError extends Error { constructor(public code: BingErrorCode) { super(code); this.name = "BingError"; } }

const API = "https://ssl.bing.com/webmaster/api.svc/json";
const WINDOW_DAYS = 90;
export const bingKey = () => env().BING_WEBMASTER_API_KEY?.trim() || null;
export const bingConfigured = () => Boolean(bingKey());

async function call(method: string, params: Record<string, string>, sleep: (ms: number) => Promise<void>): Promise<unknown> {
  const key = bingKey();
  if (!key) throw new BingError("NOT_CONFIGURED");
  const q = new URLSearchParams({ ...params, apikey: key }).toString().replace(/\+/g, "%20");
  for (let attempt = 0; ; attempt++) {
    try { return await jsonCall({ method: "GET", url: `${API}/${method}?${q}`, secrets: [key, encodeURIComponent(key)], timeoutMs: 45_000 }); }
    catch (e) {
      const st = e instanceof IntegrationHttpError ? e.status : 0;
      const msg = e instanceof Error ? e.message : "";
      const throttled = st === 429 || /throttl|quota/i.test(msg);
      if ((throttled || st === 0 || st >= 500) && attempt < 2) { await sleep((attempt + 1) * 1_500 * (throttled ? 3 : 1)); continue; }
      if (throttled) throw new BingError("QUOTA");
      if (st === 0 || st >= 500) throw new BingError("UNAVAILABLE");
      if (st === 401 || /api.?key/i.test(msg)) throw new BingError("AUTH_FAILED");
      throw new BingError("BAD_REQUEST");
    }
  }
}

const stamp = (d: Date) => `${d.toISOString().slice(0, 10)}T00:00:00`;
const params = (q: string, now: Date) => ({ q, country: "lv", language: "", startDate: stamp(new Date(now.getTime() - WINDOW_DAYS * 86_400_000)), endDate: stamp(now) });
const num = (v: unknown): number | null => { const n = typeof v === "string" ? Number(v) : v; return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.round(n) : null; };
const list = (b: unknown): Record<string, unknown>[] => { const d = (b as { d?: unknown } | null)?.d; return Array.isArray(d) ? d.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []; };
type Deps = { now?: Date; sleep?: (ms: number) => Promise<void> };
const nap = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Impressions of one phrase over the last 90 days; null = Bing has no rows for it. */
export async function bingKeywordStats(query: string, d: Deps = {}): Promise<number | null> {
  const rows = list(await call("GetKeywordStats", params(query, d.now ?? new Date()), d.sleep ?? nap));
  let sum = 0, found = false;
  for (const r of rows) { const n = num(r.Impressions); if (n != null) { sum += n; found = true; } }
  return found ? sum : null;
}

/** Related phrases for a seed with their impressions (summed per phrase). */
export async function bingRelated(query: string, d: Deps = {}): Promise<{ keyword: string; impressions: number }[]> {
  const totals = new Map<string, number>();
  for (const r of list(await call("GetRelatedKeywords", params(query, d.now ?? new Date()), d.sleep ?? nap))) {
    const text = typeof r.Query === "string" ? r.Query.replace(/\s+/g, " ").trim().toLowerCase() : "";
    const n = num(r.Impressions);
    if (text && n != null) totals.set(text, (totals.get(text) ?? 0) + n);
  }
  return [...totals].map(([keyword, impressions]) => ({ keyword, impressions }));
}
