/** M1-4: Overview `/marketing`: funnel in CRM terms, period (ends yesterday, previous of equal length), sufficiency, banners, decisions, both-business total, and the rendered view. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, apiRow, adRows, mkDeal, mkPayment, setTargets, dayAgo } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

const TODAY = "2026-11-18";
let dbm: typeof import("@/lib/db"); let sum: typeof import("@/lib/marketing/summary"); let scope: typeof import("@/lib/marketing/scope"); let per: typeof import("@/lib/marketing/period");
let flags: typeof import("@/lib/auth/flags"); let view: typeof import("@/components/marketing/overview-view");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); sum = await import("@/lib/marketing/summary"); scope = await import("@/lib/marketing/scope"); per = await import("@/lib/marketing/period"); flags = await import("@/lib/auth/flags"); view = await import("@/components/marketing/overview-view"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); flags.clearFeatureFlagCache(); u = await seedUsers(); });
const load = (who = u.owner, biz: string | undefined = "polar", p: Record<string, string> = {}) => sum.loadOverview(who, scope.resolveMarketingScope(who, biz, undefined), per.parseParams(p), TODAY);
const spend = async (from: number, to: number, eur: number, o: { clicks?: number; id?: string } = {}) => { for (let n = from; n >= to; n--) await apiRow(dayAgo(TODAY, n), "polar", o.id ?? "c1", { spend: eur, clicks: o.clicks ?? 10, leads: 1 }); };

describe("period", () => {
  it("14 days by default, ending yesterday; the previous period is the 14 days before", async () => {
    const o = await load();
    expect(o.period.range).toEqual({ from: "2026-11-04", to: "2026-11-17", days: 14 });
    expect(o.period.prev).toEqual({ from: "2026-10-21", to: "2026-11-03", days: 14 });
    expect((await load(u.owner, "polar", { p: "7d" })).period.range.from).toBe("2026-11-11");
    expect((await load(u.owner, "polar", { p: "mtd" })).period.range.from).toBe("2026-11-01");
    expect((await load(u.owner, "polar", { cmp: "off" })).period.prev).toBeNull();
  });
});

describe("funnel in CRM terms", () => {
  it("spend → leads → bookings → paid → revenue; today is excluded; the previous period is compared", async () => {
    await spend(14, 1, 10); // 140 € in the period
    await apiRow(TODAY, "polar", "c1", { spend: 999 });
    await spend(28, 15, 5); // 70 € before
    const a = await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: dayAgo(TODAY, 5) });
    await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: dayAgo(TODAY, 6) });
    await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: dayAgo(TODAY, 20) }); // previous period
    await mkDeal("polar", { source: "phone", at: dayAgo(TODAY, 6) }); // not an ad lead
    await dbm.db().insert(dbm.schema.bookings).values({ id: `m_${crypto.randomUUID()}`, startsAt: new Date(`${dayAgo(TODAY, 3)}T10:00:00Z`), contactId: a.contactId, status: "booked", origin: "manual" } as never);
    await mkPayment("polar", a.contactId, 120, dayAgo(TODAY, 3));
    const b = (await load()).blocks[0];
    expect(b.spendCents).toBe(14_000); expect(b.prevSpendCents).toBe(7_000);
    expect(b.funnel).toEqual({ leads: 2, results: 1, paid: 1, revenueCents: 12_000 });
    expect(b.prevFunnel?.leads).toBe(1);
    expect(b.cplCents).toBeNull(); expect(b.cplReason).toMatch(/2 заявки · цену покажем от 5/); expect(b.returnRatio).toBeCloseTo(12_000 / 14_000, 5);
    expect(b.series).toHaveLength(14); expect(b.prevSeries).toHaveLength(14);
    expect((await load(u.owner, "polar", { cmp: "off" })).blocks[0].prevFunnel).toBeNull();
  });
  it("no leads → no cost per lead (not zero, not infinity); no payments → no ratio", async () => {
    await spend(14, 1, 10);
    const b = (await load()).blocks[0];
    expect(b.cplCents).toBeNull(); expect(b.returnRatio).toBeNull();
  });
  it("HomeStory counts measures, not bookings", async () => {
    await apiRow(dayAgo(TODAY, 2), "homestory", "h1", { spend: 30 });
    const d = await mkDeal("homestory", { source: "meta_lead", at: dayAgo(TODAY, 4) });
    await dbm.db().insert(dbm.schema.orders).values({ number: 1, kind: "sewing", contactId: d.contactId, measureAt: new Date(`${dayAgo(TODAY, 2)}T10:00:00Z`) } as never);
    const o = await load(u.owner, "homestory");
    expect(o.blocks[0].funnel).toMatchObject({ leads: 1, results: 1 });
    expect(renderToStaticMarkup(createElement(view.OverviewView, { data: o }))).toContain("Замеры");
  });
});

describe("sufficiency", () => {
  it("none → low → enough at the boundaries: 7 days with spend and 20 clicks", async () => {
    expect((await load()).blocks[0].sufficiency.level).toBe("none");
    await spend(7, 2, 5, { clicks: 3 }); // 6 days, 18 clicks
    expect((await load()).blocks[0].sufficiency).toMatchObject({ level: "low", daysWithData: 6, clicks: 18 });
    await spend(1, 1, 5, { clicks: 1 }); // 7 days, 19 clicks
    expect((await load()).blocks[0].sufficiency.level).toBe("low");
    await spend(1, 1, 5, { clicks: 1, id: "c2" }); // 7 days, 20 clicks
    expect((await load()).blocks[0].sufficiency).toMatchObject({ level: "enough", daysWithData: 7, clicks: 20 });
  });
  it("low data is said in the view", async () => {
    await spend(3, 1, 5);
    expect(renderToStaticMarkup(createElement(view.OverviewView, { data: await load() }))).toContain("Мало данных");
  });
});

describe("banners and decisions", () => {
  it("stale ad data (last day before today − 3) gives a banner with the date; fresh data none", async () => {
    await spend(10, 5, 5);
    const stale = (await load()).banners.map((b) => b.text).join(" ");
    expect(stale).toMatch(/данные рекламы устарели: последняя строка за 13\.11/);
    await spend(1, 1, 5);
    expect((await load()).banners.filter((b) => /устарели/.test(b.text))).toHaveLength(0);
  });
  it("red tracking health gives a banner", async () => {
    await spend(14, 1, 10);
    for (let i = 0; i < 8; i++) await mkDeal("polar", { source: "web", at: dayAgo(TODAY, 3 + i) });
    expect((await load()).banners.some((b) => /плохо привязываются/.test(b.text))).toBe(true);
  });
  it("decisions block only with the assistant flag (ON by default now: empty, and null when the owner switches it off); an urgent card becomes the first banner", async () => {
    await spend(14, 1, 10);
    await setTargets(u.owner, "polar", { cplCents: 1_000, monthlyBudgetCents: 90_000 });
    expect((await load()).decisions).toEqual({ cards: [], total: 0 });
    await flags.setFeatureFlag("marketing.assistant", false);
    expect((await load()).decisions).toBeNull();
    await flags.setFeatureFlag("marketing.assistant", true);
    const store = await import("@/lib/marketing/cards/store");
    await dbm.db().insert(dbm.schema.marketingCards).values({ business: "polar", ruleKey: "G12", objectExternalId: "business", title: "Бюджет закончится раньше", observation: "Темп выше плана.", evidence: { facts: [], window: { from: "a", to: "b" }, sufficiency: "enough" } as never, proposal: { action: "Снизить дневной потолок", kind: "budget", topic: "money" } as never, urgency: "urgent", dedupeKey: "k1", shownOn: TODAY, expiresAt: new Date(Date.now() + 86_400_000) } as never);
    const o = await load();
    expect(o.decisions?.cards).toHaveLength(1); expect(o.decisions?.total).toBe(1);
    expect(o.banners[0]).toMatchObject({ tone: "bad" }); expect(o.banners[0].text).toMatch(/^Срочно: Бюджет закончится раньше/);
    void store;
  });
});

describe("both businesses and the view", () => {
  it("«Оба»: a total without a summed cost per lead, the unassigned line, a chip per business", async () => {
    await spend(3, 1, 10); await apiRow(dayAgo(TODAY, 1), "homestory", "h1", { spend: 5 });
    await adRows([{ date: dayAgo(TODAY, 2), business: null, campaignId: "x", adId: "xa", spendCents: 700 }]);
    const o = await load(u.owner, "all");
    expect(o.blocks.map((b) => b.business)).toEqual(["polar", "homestory"]);
    expect(o.total?.spendCents).toBe(3_000 + 500 + 700); expect(o.unassigned?.spendCents).toBe(700);
    const html = renderToStaticMarkup(createElement(view.OverviewView, { data: o }));
    expect(html).toContain("не складываем"); expect(html).toMatch(/Не распределено/);
    expect(o.banners.some((b) => /Не распределено/.test(b.text))).toBe(true);
  });
  it("a manager of one business sees only it, and no total", async () => {
    await spend(3, 1, 10); await apiRow(dayAgo(TODAY, 1), "homestory", "h1", { spend: 5 });
    const o = await load(u.mgrPolar, "all");
    expect(o.blocks.map((b) => b.business)).toEqual(["polar"]); expect(o.total).toBeNull(); expect(o.unassigned).toBeNull();
  });
  it("the view has no NaN / undefined / [object], a table fallback for the charts, and the source switch changes the leads", async () => {
    await spend(14, 1, 10);
    await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: dayAgo(TODAY, 3) });
    const o = await load();
    const html = renderToStaticMarkup(createElement(view.OverviewView, { data: o }));
    for (const bad of ["NaN", "undefined", "[object", "Infinity"]) expect(html).not.toContain(bad);
    expect(html).toContain("Показать таблицей"); expect(html).toContain('role="img"'); expect(html).toContain("Путь до денег");
    expect(html).toContain("Заявки с рекламы");
    expect(renderToStaticMarkup(createElement(view.OverviewView, { data: o, src: "acct" }))).toContain("Обращения по данным Meta");
  });
  it("Change: nothing on a tiny base, arrow and words otherwise", () => {
    const f = (props: Parameters<typeof view.Change>[0]) => renderToStaticMarkup(createElement(view.Change, props));
    expect(f({ cur: 1, prev: 0 })).toContain("без изменений");
    expect(f({ cur: 10, prev: 5 })).toContain("▲ +100 %"); expect(f({ cur: 10, prev: 5 })).toContain("лучше");
    expect(f({ cur: 10, prev: 5, goodWhenUp: false })).toContain("хуже");
    expect(f({ cur: 4, prev: null })).toBe("");
  });
});
