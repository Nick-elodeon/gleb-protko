/** M1-2: BUC throttling of the Marketing API: headers → load, slow down at 75 %, stop at 95 %, backoff on rate-limit codes, never a blind loop. */
import { describe, it, expect } from "vitest";
import { useTestEnv } from "./setup-db";
useTestEnv();
import { BucThrottle, ThrottleStop, delayForPct, isAuthError, isRateLimitError, parseUsage } from "@/lib/ads/buc";
import { MetaApiError } from "@/lib/integrations/http";

const H = (o: Record<string, unknown>) => new Headers(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, JSON.stringify(v)])));
const ok = (data: unknown, headers = new Headers()) => async () => ({ data, headers });

describe("parseUsage", () => {
  it("takes the highest load of the three headers and the regain time", () => {
    const u = parseUsage(H({
      "x-business-use-case": { "111": [{ type: "ads_insights", call_count: 28, total_cputime: 80, total_time: 40, estimated_time_to_regain_access: 5, ads_api_access_tier: "development_access" }] },
      "x-ad-account-usage": { acc_id_util_pct: 12, reset_time_duration: 100 },
      "x-fb-ads-insights-throttle": { app_id_util_pct: 3, acc_id_util_pct: 9 },
    }));
    expect(u.pct).toBe(80);
    expect(u.regainSec).toBe(300); // 5 minutes
    expect(u.tier).toBe("development_access");
  });
  it("no headers or garbage → zero load", () => {
    expect(parseUsage(null).pct).toBe(0);
    expect(parseUsage(new Headers({ "x-ad-account-usage": "not json" })).pct).toBe(0);
  });
});

describe("delay policy", () => {
  it("none below 75 %, grows linearly to 30 s at 95 %", () => {
    expect(delayForPct(74.9)).toBe(0);
    expect(delayForPct(75)).toBe(2000);
    expect(delayForPct(85)).toBe(16000);
    expect(delayForPct(95)).toBe(30000);
  });
});

describe("BucThrottle", () => {
  it("full speed under 75 %; between 75 and 95 % it sleeps; at 95 % it stops with the regain time", async () => {
    const slept: number[] = [];
    const t = new BucThrottle({ sleep: async (ms) => { slept.push(ms); } });
    await t.run(ok({ a: 1 }, H({ "x-ad-account-usage": { acc_id_util_pct: 40 } })));
    expect(slept).toEqual([]);
    await t.run(ok({ a: 1 }, H({ "x-ad-account-usage": { acc_id_util_pct: 80 } })));
    expect(slept).toEqual([delayForPct(80)]);
    await expect(t.run(ok({ a: 1 }, H({ "x-ad-account-usage": { acc_id_util_pct: 96, reset_time_duration: 600 } })))).rejects.toMatchObject({ name: "ThrottleStop", retryAfterSec: 600 });
    expect(t.maxPct).toBe(96);
    expect(t.ops).toBe(3);
  });

  it("rate-limit error codes: exponential backoff, then a stop (not an endless loop)", async () => {
    const slept: number[] = [];
    const t = new BucThrottle({ sleep: async (ms) => { slept.push(ms); }, backoffBaseMs: 1000, maxRetries: 3 });
    let n = 0;
    const err = () => { n++; throw new MetaApiError("limit", 400, 80004); };
    await expect(t.run(async () => err())).rejects.toBeInstanceOf(ThrottleStop);
    expect(n).toBe(4); // first try + 3 retries
    expect(slept).toEqual([1000, 2000, 4000]);
    expect(t.errors).toBe(4);
  });

  it("a rate-limit error that clears on retry returns the data", async () => {
    const t = new BucThrottle({ sleep: async () => undefined, backoffBaseMs: 1 });
    let n = 0;
    const r = await t.run(async () => { if (n++ < 2) throw new MetaApiError("x", 400, 17); return { data: { ok: true }, headers: new Headers() }; });
    expect(r).toEqual({ ok: true });
  });

  it("error 190 and other API errors are not retried; transient 5xx is retried", async () => {
    const t = new BucThrottle({ sleep: async () => undefined, backoffBaseMs: 1 });
    let n = 0;
    await expect(t.run(async () => { n++; throw new MetaApiError("bad token", 400, 190); })).rejects.toMatchObject({ code: 190 });
    expect(n).toBe(1);
    n = 0;
    await expect(t.run(async () => { n++; throw new MetaApiError("bad field", 400, 100); })).rejects.toMatchObject({ code: 100 });
    expect(n).toBe(1);
    n = 0;
    const r = await t.run(async () => { if (n++ === 0) throw new MetaApiError("oops", 503, undefined, undefined, true); return { data: 1, headers: new Headers() }; });
    expect(r).toBe(1);
  });

  it("classifiers", () => {
    expect(isRateLimitError(new MetaApiError("", 400, 613))).toBe(true);
    expect(isRateLimitError(new MetaApiError("", 400, 1504022))).toBe(true);
    expect(isRateLimitError(new MetaApiError("", 400, 80000))).toBe(true);
    expect(isRateLimitError(new MetaApiError("", 400, 80014))).toBe(true);
    expect(isRateLimitError(new MetaApiError("", 400, 100))).toBe(false);
    expect(isAuthError(new MetaApiError("", 400, 190))).toBe(true);
    expect(isAuthError(new Error("x"))).toBe(false);
  });
});

describe("the real header name", () => {
  it("reads X-Business-Use-Case-Usage as Meta sends it", () => {
    const u = parseUsage(H({ "x-business-use-case-usage": { "111": [{ type: "ads_insights", call_count: 96, total_cputime: 2, total_time: 1, estimated_time_to_regain_access: 2 }] } }));
    expect(u.pct).toBe(96);
    expect(u.regainSec).toBe(120);
  });
});
