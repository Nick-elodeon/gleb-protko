/** The Google Ads Script, December 2026: search share on campaigns and device / hour breakdowns; a cabinet that refuses either still sends the rest. Pure (vm sandbox, no DB). */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { IngestPayload } from "@/lib/ads/google-script/payload";

const DAY = "2026-12-01";
const src = readFileSync("docs/runbooks/google-ads-script.js", "utf8");

function run(o: { shareFails?: boolean; breakdownsFail?: boolean } = {}) {
  const queries: string[] = [];
  const gaql = (q: string) => {
    queries.push(q);
    const m = { costMicros: 10_000_000, impressions: 400, clicks: 20, conversions: 1, conversionsValue: 0 };
    if (q.includes("segments.device")) { if (o.breakdownsFail) throw new Error("no device"); return [{ campaign: { id: 111 }, segments: { date: DAY, device: "MOBILE" }, metrics: m }, { campaign: { id: 111 }, segments: { date: DAY, device: "DESKTOP" }, metrics: { ...m, costMicros: 0, impressions: 0, clicks: 0 } }]; }
    if (q.includes("segments.hour")) { if (o.breakdownsFail) throw new Error("no hour"); return [{ campaign: { id: 111 }, segments: { date: DAY, hour: 9 }, metrics: m }]; }
    if (q.includes("FROM campaign WHERE")) {
      if (q.includes("search_impression_share") && o.shareFails) throw new Error("share not allowed");
      return [{ campaign: { id: 111, name: "HS | Search", status: "ENABLED" }, campaignBudget: { amountMicros: 15_000_000 }, segments: { date: DAY },
        metrics: { ...m, ...(q.includes("search_impression_share") ? { searchImpressionShare: 0.62, searchBudgetLostImpressionShare: 0.28, searchRankLostImpressionShare: 0.1, topImpressionPercentage: 0.7, absoluteTopImpressionPercentage: "" } : {}) } }];
    }
    return [];
  };
  const posted: string[] = [];
  const sandbox = {
    AdsApp: { currentAccount: () => ({ getTimeZone: () => "Europe/Riga", getCurrencyCode: () => "EUR", getCustomerId: () => "273-479-5144" }), search: (q: string) => { const rs = gaql(q); let i = 0; return { hasNext: () => i < rs.length, next: () => rs[i++] }; } },
    Utilities: { formatDate: (_d: Date, _tz: string, f: string) => (f === "H" ? "10" : DAY), computeHmacSha256Signature: () => [1, 2, 3], sleep: () => undefined, Charset: { UTF_8: "UTF-8" } },
    Logger: { log: () => undefined }, Math, Date, JSON, Number, String, Error, isFinite, parseInt,
    UrlFetchApp: { fetch: (_u: string, x: { payload: string }) => { posted.push(x.payload); return { getResponseCode: () => 200, getContentText: () => "{}" }; } },
  };
  vm.createContext(sandbox);
  vm.runInContext(src.replace("https://ВАШ-АДРЕС-ПАНЕЛИ", "https://panel.example.com").replace("ВСТАВЬТЕ_СЕКРЕТ_ИЗ_RAILWAY", "k".repeat(64)), sandbox);
  let error: unknown = null;
  try { vm.runInContext("main()", sandbox); } catch (e) { error = e; }
  return { posted: posted.map((p) => IngestPayload.parse(JSON.parse(p))), error, queries };
}

describe("script v2: share and breakdowns", () => {
  it("campaigns carry the search share (0..1, empty values left out); device and hour rows are sent, zero rows are not", () => {
    const { posted, error } = run();
    expect(error).toBeNull();
    const day = posted[0].days[0];
    expect(day.campaigns[0]).toMatchObject({ searchIs: 0.62, searchBudgetLostIs: 0.28, searchRankLostIs: 0.1, topImpPct: 0.7 });
    expect(day.campaigns[0].absTopImpPct).toBeUndefined();
    expect(day.breakdowns.map((b) => [b.dimension, b.value])).toEqual([["device", "MOBILE"], ["hour", "09"]]);
  });
  it("a cabinet that refuses the share fields: campaigns are read again without them, once (no doubles)", () => {
    const { posted, error, queries } = run({ shareFails: true });
    expect(error).toBeNull();
    expect(posted[0].days[0].campaigns).toHaveLength(1);
    expect(posted[0].days[0].campaigns[0].searchIs).toBeUndefined();
    expect(queries.filter((q) => q.includes("FROM campaign WHERE") && q.includes("campaign.name")).length).toBe(2);
  });
  it("breakdowns are optional: their failure is logged, the run succeeds with the rest", () => {
    const { posted, error } = run({ breakdownsFail: true });
    expect(error).toBeNull();
    expect(posted[0].days[0].breakdowns).toEqual([]);
    expect(posted[0].days[0].campaigns).toHaveLength(1);
  });
});
