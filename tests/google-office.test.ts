/**
 * Google section at the level of the Meta one: overview numbers per business (never mixed), comparison, campaign → groups → keywords with
 * Quality Score, search terms with negative suggestions (suggest only), breakdowns from the extended script payload, the gap backfill by the
 * daily 30-day run, and «Офис маркетологов» (roles with a fake model, cost, cache, rules fallback, number check, access).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers } from "./helpers/seed";

useTestEnv();
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: (...a: unknown[]) => (enqueue as (...x: unknown[]) => Promise<string>)(...a), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/ads/google/overview", useSearchParams: () => new URLSearchParams(), redirect: (u: string) => { throw new Error(`redirect ${u}`); }, notFound: () => { throw new Error("notFound"); } }));

let dbm: typeof import("@/lib/db"), IN: typeof import("@/lib/ads/google-script/ingest"), P: typeof import("@/lib/ads/google-script/payload");
let G: typeof import("@/lib/ads/google-overview"), OR: typeof import("@/lib/ads/office/run"), OV: typeof import("@/lib/ads/office/verify"), RU: typeof import("@/lib/ads/office/rules"), OF: typeof import("@/lib/ads/office/facts");
let AI: typeof import("@/lib/ai");
let u: Awaited<ReturnType<typeof seedUsers>>;
const TODAY = "2026-12-02", NOW = new Date("2026-12-02T10:00:00Z");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const range = (from: string, to: string) => { const o: string[] = []; for (let d = from; d <= to; d = dayAdd(d, 1)) o.push(d); return o; };

beforeAll(async () => {
  dbm = await import("@/lib/db"); IN = await import("@/lib/ads/google-script/ingest"); P = await import("@/lib/ads/google-script/payload");
  G = await import("@/lib/ads/google-overview"); OR = await import("@/lib/ads/office/run"); OV = await import("@/lib/ads/office/verify"); RU = await import("@/lib/ads/office/rules"); OF = await import("@/lib/ads/office/facts");
  AI = await import("@/lib/ai");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); u = await seedUsers(); enqueue.mockClear();
  await dbm.db().execute(sql`insert into ad_binding_rules (kind, pattern, business, priority) values ('prefix', '^(prc|polar)(?![a-z0-9])', 'polar', 100), ('prefix', '^(hs|homestory)(?![a-z0-9])', 'homestory', 100)`);
});

type Day = { date: string; scale?: number; extra?: boolean };
/** One script payload: HomeStory campaign 111 (10 € / 20 clicks / 1 conversion a day × scale) and Polar 222 (5 €). */
function payload(days: Day[]) {
  return P.IngestPayload.parse({
    v: 1, customerId: "273-479-5144", currency: "EUR", timezone: "Europe/Riga", generatedAt: NOW.toISOString(),
    days: days.map(({ date, scale = 1, extra = false }) => ({
      date,
      campaigns: [
        { id: "111", name: "HS | Search | Шторы", status: "ENABLED", budgetMicros: 15_000_000, costMicros: 10_000_000 * scale, impressions: 400, clicks: 20, conversions: 1, conversionsValue: 0, searchIs: 0.6, searchBudgetLostIs: 0.3, searchRankLostIs: 0.1 },
        { id: "222", name: "PRC_search_plunge", status: "ENABLED", costMicros: 5_000_000, impressions: 100, clicks: 5, conversions: 0, conversionsValue: 0 },
      ],
      adGroups: [{ id: "1110", campaignId: "111", name: "Пошив штор", costMicros: 10_000_000 * scale, impressions: 400, clicks: 20, conversions: 1, conversionsValue: 0 }],
      keywords: [{ id: "9", adGroupId: "1110", campaignId: "111", text: "пошив штор рига", matchType: "PHRASE", costMicros: 8_000_000 * scale, impressions: 300, clicks: 15, conversions: 1, conversionsValue: 0, qualityScore: 4, ctr: "BELOW_AVERAGE", adRelevance: "AVERAGE", landing: "ABOVE_AVERAGE", cpcBidMicros: 600_000 }],
      searchTerms: extra ? [
        { campaignId: "111", adGroupId: "1110", term: "шторы бесплатно скачать картинки", matchedKeyword: "пошив штор рига", matchType: "PHRASE", clicks: 20, impressions: 100, costMicros: 9_000_000, conversions: 0 },
        { campaignId: "111", adGroupId: "1110", term: "пошив штор рига цена", matchedKeyword: "пошив штор рига", matchType: "PHRASE", clicks: 10, impressions: 80, costMicros: 6_000_000, conversions: 2 },
        { campaignId: "111", adGroupId: "1110", term: "шторы звоните +371 2000 0000", matchedKeyword: "пошив штор рига", matchType: "PHRASE", clicks: 1, impressions: 3, costMicros: 300_000, conversions: 0 },
      ] : [],
      breakdowns: extra ? [
        { campaignId: "111", dimension: "device", value: "MOBILE", costMicros: 7_000_000, impressions: 300, clicks: 15, conversions: 0 },
        { campaignId: "111", dimension: "device", value: "DESKTOP", costMicros: 3_000_000, impressions: 100, clicks: 5, conversions: 1 },
        { campaignId: "111", dimension: "hour", value: "09", costMicros: 10_000_000, impressions: 400, clicks: 20, conversions: 1 },
      ] : [],
    })),
  });
}
const ingest = (days: Day[]) => IN.ingestPayload(payload(days), { bytes: 1, now: NOW });
/** Seeds 11-01 … 12-01 with the 11-18 … 11-30 gap (the outage of the script). */
async function seedWithGap() {
  await ingest(range("2026-11-01", "2026-11-17").map((date) => ({ date })));
  await ingest([{ date: "2026-12-01", extra: true }]);
}

describe("the gap 2026-11-18 … 12-02 and the daily 30-day run", () => {
  it("missing days are listed; the 30-day run fills them and overwrites the old ones without doubling", async () => {
    await seedWithGap();
    const before = await G.feedInfo("homestory", "2026-11-03", "2026-12-02", TODAY);
    expect(before.missingDays).toEqual([...range("2026-11-18", "2026-11-30"), "2026-12-02"]);
    // the run of 04:00 sends the last 30 days of the cabinet (11-02 … 12-01), numbers of old days changed by Google
    await ingest(range("2026-11-02", "2026-12-01").map((date) => ({ date, scale: 2, extra: date === "2026-12-01" })));
    const after = await G.feedInfo("homestory", "2026-11-03", "2026-12-02", TODAY);
    expect(after.missingDays).toEqual(["2026-12-02"]); // only today, not sent yet
    const [c] = await rows<{ n: number; dup: number; spend: number }>(sql`select count(*)::int n, (count(*) - count(distinct (object_external_id, date)))::int dup, sum(spend_cents)::int spend from ads_stats_daily where level = 'campaign' and business = 'homestory'`);
    expect(c.dup).toBe(0);
    expect(c.n).toBe(31); // 11-01 (only in the first run) + 11-02 … 12-01
    expect(c.spend).toBe(1000 + 30 * 2000); // the old 11-02 … 11-17 rows replaced by the new numbers
  });
  it("a closed month is not rewritten by the backfill (the documented exception)", async () => {
    await ingest([{ date: "2026-10-30" }]);
    await dbm.db().execute(sql`insert into month_closes (period, status, closed_at) values ('2026-10', 'closed', now())`);
    await ingest([{ date: "2026-10-30", scale: 3 }]);
    const [r] = await rows<{ s: number }>(sql`select spend_cents s from ads_stats_daily where level = 'campaign' and object_external_id = '111' and date = '2026-10-30'`);
    expect(r.s).toBe(1000);
  });
});

describe("overview per business", () => {
  it("HomeStory and Polar are never mixed; the comparison window has the same length right before", async () => {
    await ingest(range("2026-11-01", "2026-12-01").map((date) => ({ date })));
    const hs = await G.loadGoogleOverview("homestory", { p: "7d" }, TODAY);
    expect(hs.period).toMatchObject({ from: "2026-11-26", to: "2026-12-02", prevFrom: "2026-11-19", prevTo: "2026-11-25" });
    expect(hs.totals).toMatchObject({ spendCents: 6 * 1000, clicks: 6 * 20, impressions: 6 * 400, conversions: 6 });
    expect(hs.prev).toMatchObject({ spendCents: 7 * 1000 });
    expect(hs.campaigns.map((c) => c.name)).toEqual(["HS | Search | Шторы"]);
    expect(hs.series).toHaveLength(7);
    expect(hs.derived.cpaCents).toBe(1000);
    expect(hs.share.budgetLostIs).toBeCloseTo(0.3, 5);
    const pol = await G.loadGoogleOverview("polar", { p: "7d" }, TODAY);
    expect(pol.totals.spendCents).toBe(6 * 500);
    expect(pol.campaigns.map((c) => c.name)).toEqual(["PRC_search_plunge"]);
  });
  it("periods: 90 days and the previous calendar month; funnel steps", () => {
    expect(G.resolveGPeriod("90d", TODAY)).toMatchObject({ from: "2026-09-04", to: "2026-12-02", days: 90 });
    expect(G.resolveGPeriod("lastmonth", TODAY)).toMatchObject({ from: "2026-11-01", to: "2026-11-30", prevFrom: "2026-10-02", prevTo: "2026-10-31" });
    expect(G.resolveGPeriod("junk", TODAY).key).toBe("30d");
    const f = G.funnel({ spendCents: 0, impressions: 1000, clicks: 50, conversions: 5, conversionsValueCents: 0 });
    expect(f.map((s) => [s.value, s.ofStart, s.ofPrev])).toEqual([[1000, 1, null], [50, 0.05, 0.05], [5, 0.005, 0.1]]);
  });
  it("the render says these are Google's numbers, not confirmed sales, and links each campaign", async () => {
    await ingest(range("2026-11-20", "2026-12-01").map((date) => ({ date })));
    const { GoogleOverviewView } = await import("@/components/ads/google/overview");
    const html = renderToStaticMarkup(createElement(GoogleOverviewView, { o: await G.loadGoogleOverview("homestory", { p: "7d" }, TODAY), money: true, q: "", showTitle: true }));
    expect(html).toContain("Цифры Google, не подтверждённые продажи");
    expect(html).toContain('href="/ads/google/campaign/111"');
    expect(html).not.toContain("PRC_search_plunge");
    expect(html).toContain("Путь от показа до конверсии");
  });
});

describe("campaign page, Quality Score, search terms, breakdowns", () => {
  it("groups → keywords with the three parts of Quality Score and the bid; terms with suggestions only where they are safe", async () => {
    await seedWithGap();
    const d = (await G.loadCampaignDetail("homestory", "111", { p: "30d" }, TODAY))!;
    expect(d.campaign.name).toBe("HS | Search | Шторы");
    expect(d.adGroups[0].name).toBe("Пошив штор");
    expect(d.adGroups[0].keywords[0]).toMatchObject({ text: "пошив штор рига", qs: 4, qsCtr: "BELOW_AVERAGE", qsRelevance: "AVERAGE", qsLanding: "ABOVE_AVERAGE", cpcBidCents: 60 });
    const by = new Map(d.terms.map((t) => [t.term, t]));
    expect(by.get("шторы бесплатно скачать картинки")!.suggestion).toMatchObject({ state: "suggest", matchType: "EXACT" });
    expect(by.get("пошив штор рига цена")!.suggestion).toBeNull(); // converted
    expect(await G.loadCampaignDetail("polar", "111", {}, TODAY)).toBeNull(); // another business's campaign
  });
  it("suggestNegative: never for a converting / relevant-by-you / already added term; blocked when it cuts an active keyword", () => {
    const base = { term: "пошив штор", clicks: 30, costCents: 3000, conversions: 0, crmLeads: 0, label: null, labelBy: null, added: false } as const;
    expect(G.suggestNegative(base, { protectedKeywords: ["пошив штор рига"], cpaCents: null })).toMatchObject({ state: "blocked", conflicts: ["пошив штор рига"] });
    expect(G.suggestNegative({ ...base, term: "шторы икеа" }, { protectedKeywords: ["пошив штор рига"], cpaCents: null })).toMatchObject({ state: "suggest" });
    expect(G.suggestNegative({ ...base, conversions: 1 }, { protectedKeywords: [], cpaCents: null })).toBeNull();
    expect(G.suggestNegative({ ...base, crmLeads: 1 }, { protectedKeywords: [], cpaCents: null })).toBeNull();
    expect(G.suggestNegative({ ...base, added: true }, { protectedKeywords: [], cpaCents: null })).toBeNull();
    expect(G.suggestNegative({ ...base, label: "relevant", labelBy: "human" }, { protectedKeywords: [], cpaCents: null })).toBeNull();
    expect(G.suggestNegative({ ...base, clicks: 3, costCents: 100 }, { protectedKeywords: [], cpaCents: 5000 })).toBeNull();
    expect(G.suggestNegative({ ...base, term: "x".repeat(90) }, { protectedKeywords: [], cpaCents: null })).toMatchObject({ state: "blocked" });
  });
  it("device / hour from the script; day of week from the daily rows; search share from the campaign rows", async () => {
    await seedWithGap();
    const b = await G.loadBreakdowns("homestory", "2026-11-01", "2026-12-01");
    expect(b.hasScriptBreakdowns).toBe(true);
    expect(b.device.map((d) => [d.value, d.spendCents])).toEqual([["MOBILE", 700], ["DESKTOP", 300]]);
    expect(b.hour).toHaveLength(24);
    expect(b.hour[9]).toMatchObject({ value: "09", clicks: 20 });
    expect(b.dow).toHaveLength(7);
    expect(b.dow.reduce((a, r) => a + r.spendCents, 0)).toBe(18 * 1000);
    expect((await G.loadBreakdowns("polar", "2026-11-01", "2026-12-01")).hasScriptBreakdowns).toBe(false);
    const [s] = await rows<{ search_is: number; search_budget_lost_is: number }>(sql`select search_is, search_budget_lost_is from ads_stats_daily where level = 'campaign' and object_external_id = '111' limit 1`);
    expect(s.search_is).toBeCloseTo(0.6, 5); expect(s.search_budget_lost_is).toBeCloseTo(0.3, 5);
  });
  it("an old script payload (without share and breakdowns) is still accepted", () => {
    const p = P.IngestPayload.parse({ v: 1, customerId: "2734795144", currency: "EUR", timezone: "Europe/Riga", generatedAt: NOW.toISOString(), days: [{ date: "2026-12-01", campaigns: [{ id: "1", name: "x", costMicros: 1, impressions: 1, clicks: 0 }] }] });
    expect(p.days[0].breakdowns).toEqual([]);
    expect(p.days[0].campaigns[0].searchIs).toBeUndefined();
    expect(() => P.IngestPayload.parse({ ...p, days: [{ date: "2026-12-01", breakdowns: [{ campaignId: "1", dimension: "geo", value: "x", costMicros: 0, impressions: 0, clicks: 0 }] }] })).toThrow();
  });
});

describe("the number check of the office", () => {
  it("reads Russian numbers; accepts rounding, rejects invented numbers; small counts always pass", () => {
    expect(OV.numbersIn("1 234,56 €")).toEqual([1234.56]);
    expect(OV.numbersIn("−12,5 % за 2026-11-18")).toEqual([12.5]);
    const facts = OV.factNumbers({ a: 1234.56, b: { c: [12.4, "кампания 777"] } });
    expect(OV.known(1234.56, facts)).toBe(true);
    expect(OV.known(12, facts)).toBe(true); // 12,4 rounded
    expect(OV.known(777, facts)).toBe(true);
    expect(OV.known(3, facts)).toBe(true);
    expect(OV.known(4321, facts)).toBe(false);
    const a = (title: string, value: string) => ({ priority: 1, title, what: "", why: "", evidence: [{ metric: "m", value }], expectedEffect: "", risk: "", area: "кабинет" as const, horizon: "неделя" as const, confidence: "medium" as const, challenge: "" });
    const v = OV.verifyActions([a("ok", "1 234,56 €"), a("bad", "9 999 €"), { ...a("mixed", "12 %"), evidence: [{ metric: "x", value: "12 %" }, { metric: "y", value: "5555" }] }], { a: 1234.56, b: 12.4 });
    expect(v.actions.map((x) => x.title)).toEqual(["ok", "mixed"]);
    expect(v.actions[1].dropped).toEqual([{ metric: "y", value: "5555" }]);
    expect(v.unverified.map((x) => x.title)).toEqual(["bad"]);
  });
});

describe("«Офис маркетологов»", () => {
  /** The fake gateway: an answer per role (the role is in `logInput`), cost 1,5 cents each. */
  const fakeAsk = (over: Partial<Record<string, unknown>> = {}) => vi.fn(async (c: { logInput?: Record<string, unknown>; system?: string; messages: { content: unknown }[]; tier: string; schema: unknown }) => {
    const role = String(c.logInput?.role);
    const facts = JSON.parse(String(c.messages[0].content).match(/<untrusted id="facts"[^>]*>\n([\s\S]*?)\n<\/untrusted>/u)![1]);
    const spend = String(facts.totals.spend_eur).replace(".", ",");
    const body = over[role] ?? (role === "chief"
      ? { summary: "Реклама работает ровно.", verdict: "Поднять бюджет поиска", actions: [
          { title: "Поднять бюджет", what: "Шаги", why: "Бюджет режет показы", evidence: [{ metric: "расход", value: `${spend} €` }, { metric: "потеряно из-за бюджета", value: `${facts.search_share.lost_budget_pct} %` }], expectedEffect: "", risk: "", area: "бюджет", horizon: "неделя", confidence: "medium", challenge: "" },
          { title: "Выдумка", what: "", why: "", evidence: [{ metric: "выручка", value: "98 765 €" }], expectedEffect: "", risk: "", area: "кабинет", horizon: "неделя", confidence: "low", challenge: "" },
        ], dataGaps: ["мало конверсий"], disagreements: [], watch: ["цена конверсии"] }
      : role === "devil" ? { headline: "Осторожно", challenges: [{ target: "Поднять бюджет", objection: "сезон", verdict: "weaken", evidence: [] }], questions: [] }
      : { headline: `${role}: всё видно`, findings: [{ title: "Бюджет", detail: "режет показы", severity: "high", evidence: [] }], actions: [], questions: [] });
    if (body instanceof Error) throw body;
    return { text: JSON.stringify(body), stopReason: "end_turn", costCents: 1.5, aiRunId: `run-${role}`, model: c.tier === "fast" ? "claude-haiku" : "claude-main" };
  });

  it("start → cache → force; experts in parallel, devil, chief; cost is the sum; an invented number is not advice; facts mask phones", async () => {
    await seedWithGap();
    await ingest(range("2026-11-02", "2026-12-01").map((date) => ({ date, extra: date === "2026-12-01" })));
    const r1 = await OR.startOffice(u.owner, { business: "homestory", p: "30d" }, { today: TODAY, enqueue: async () => "j" });
    expect(r1).toMatchObject({ cached: false, reused: false });
    expect(r1.report).toMatchObject({ status: "queued", periodFrom: "2026-11-02", periodTo: "2026-12-01", business: "homestory" }); // complete days: up to yesterday
    const facts = JSON.stringify(r1.report.facts);
    expect(facts).not.toContain("2000 0000");
    expect(facts).not.toContain("PRC_search_plunge"); // Polar never in HomeStory's facts
    // a second click while it is queued returns the same run
    expect((await OR.startOffice(u.owner, { business: "homestory", p: "30d" }, { today: TODAY, enqueue: async () => "j" })).reused).toBe(true);

    const ask = fakeAsk();
    await OR.executeOffice(r1.report.id, { ask: ask as never });
    expect(ask).toHaveBeenCalledTimes(6);
    const tiers = Object.fromEntries(ask.mock.calls.map(([c]) => [String((c as { logInput: { role: string } }).logInput.role), (c as { tier: string }).tier]));
    expect(tiers).toEqual({ ppc: "main", performance: "fast", analyst: "main", local: "fast", devil: "main", chief: "main" });
    const done = await OR.getOffice(u.owner, r1.report.id);
    expect(done).toMatchObject({ status: "done", mode: "ai", progress: 100 });
    expect(done.costCents).toBeCloseTo(9, 5);
    expect(done.aiRunIds).toHaveLength(6);
    const rep = done.report as unknown as import("@/lib/ads/office/types").OfficeReport;
    expect(rep.actions.map((a) => a.title)).toEqual(["Поднять бюджет"]);
    expect(rep.unverified.map((a) => a.title)).toEqual(["Выдумка"]);
    expect((done.experts as unknown[]).length).toBe(5);

    // the same numbers → the stored report; «Пересчитать» → a new row
    const again = await OR.startOffice(u.owner, { business: "homestory", p: "30d" }, { today: TODAY, enqueue: async () => "j" });
    expect(again).toMatchObject({ cached: true });
    expect(again.report.id).toBe(r1.report.id);
    const forced = await OR.startOffice(u.owner, { business: "homestory", p: "30d", force: true }, { today: TODAY, enqueue: async () => "j" });
    expect(forced.report.id).not.toBe(r1.report.id);

    const { OfficeReportView } = await import("@/components/ads/google/office");
    const html = renderToStaticMarkup(createElement(OfficeReportView, { r: done, canRun: true }));
    expect(html).toContain("Поднять бюджет");
    expect(html).toContain("Без подтверждения цифрами (1)");
    expect(html).toContain("0,09 €");
  });

  it("without the model the report is made by the rules from the same numbers (and they pass the number check)", async () => {
    await ingest(range("2026-11-02", "2026-12-01").map((date) => ({ date, extra: date === "2026-12-01" })));
    const r = await OR.startOffice(u.owner, { business: "homestory", p: "30d" }, { today: TODAY, enqueue: async () => "j" });
    const ask = vi.fn(async () => { throw new AI.AiUnavailable("no_key"); });
    await OR.executeOffice(r.report.id, { ask: ask as never });
    const done = await OR.getOffice(u.owner, r.report.id);
    expect(done).toMatchObject({ status: "done", mode: "rules" });
    expect(done.note).toMatch(/ИИ недоступен/);
    const rep = done.report as unknown as import("@/lib/ads/office/types").OfficeReport;
    expect(rep.actions.length).toBeGreaterThan(0);
    expect(rep.unverified).toEqual([]);
    expect(rep.actions.some((a) => /бюджет/i.test(a.title))).toBe(true); // 30 % lost to budget at the average price
  });

  it("a failed expert does not stop the office; a failed chief leaves the rules' actions and says so", async () => {
    await ingest(range("2026-11-02", "2026-12-01").map((date) => ({ date })));
    const r = await OR.startOffice(u.owner, { business: "homestory", p: "30d" }, { today: TODAY, enqueue: async () => "j" });
    await OR.executeOffice(r.report.id, { ask: fakeAsk({ local: new Error("timeout"), chief: new Error("bad json") }) as never });
    const done = await OR.getOffice(u.owner, r.report.id);
    expect(done.status).toBe("done");
    expect(done.note).toMatch(/Сводка руководителя не получилась/);
    expect(done.note).toMatch(/Эксперт по рынку Риги/);
    expect((done.report as { actions: unknown[] }).actions.length).toBeGreaterThan(0);
  });

  it("rights: another business's manager can neither start nor read; a second delivery of the job does nothing", async () => {
    await ingest([{ date: "2026-12-01" }]);
    await expect(OR.startOffice(u.mgrPolar, { business: "homestory" }, { today: TODAY, enqueue: async () => "j" })).rejects.toMatchObject({ status: 403 });
    const r = await OR.startOffice(u.mgrHs, { business: "homestory" }, { today: TODAY, enqueue: async () => "j" });
    await expect(OR.getOffice(u.mgrPolar, r.report.id)).rejects.toMatchObject({ status: 404 });
    const ask = fakeAsk();
    await OR.executeOffice(r.report.id, { ask: ask as never });
    await OR.executeOffice(r.report.id, { ask: ask as never });
    expect(ask).toHaveBeenCalledTimes(6);
  });

  it("the rules cite only numbers of the facts", async () => {
    await seedWithGap();
    const f = await OF.buildOfficeFacts("homestory", "30d", "2026-12-01");
    expect(f.data_quality.missing_days_count).toBe(13);
    const acts = RU.ruleActions(f);
    expect(acts[0].title).toMatch(/пропущенных дней/);
    expect(OV.verifyActions(acts, f).unverified).toEqual([]);
  });
});
