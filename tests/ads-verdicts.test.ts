/** П7 (§10.3): у каждого объявления вердикт словами по правилам G1/M6 (пороги те же), причина в одну строку и «?» ≤240 знаков. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, adRows, setTargets, dayAgo } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const TODAY = "2026-11-18";
let V: typeof import("@/lib/ads/verdicts"); let L: typeof import("@/lib/numbers/ad-verdicts"); let dbm: typeof import("@/lib/db");
let S: typeof import("@/lib/ads/sources"); let C: typeof import("@/components/ads/verdicts");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { V = await import("@/lib/ads/verdicts"); L = await import("@/lib/numbers/ad-verdicts"); dbm = await import("@/lib/db"); S = await import("@/lib/ads/sources"); C = await import("@/components/ads/verdicts"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); });

const unit = (id: string, perDay: { spend: number; impr?: number; clicks?: number; leads?: number }, days = 14, group = "g1", platform: "meta" | "google" = "meta") => ({
  id, name: id, campaignName: "Кампания", platform, business: "homestory" as const, groupKey: group,
  days: Array.from({ length: days }, (_, i) => ({ date: dayAgo(TODAY, i + 1), spendCents: perDay.spend, impressions: perDay.impr ?? 500, clicks: perDay.clicks ?? 20, leads: perDay.leads ?? 0 })),
});
const ctx = { today: TODAY, targetCents: 2000 };

describe("verdict words", () => {
  it("M6: spent two targets with no leads while a neighbour gets leads → «не работает»", () => {
    const rows = V.judgeAll([unit("weak", { spend: 500 }), unit("good", { spend: 500, leads: 1 })], ctx);
    const weak = rows.find((r) => r.id === "weak")!;
    expect(weak.verdict.word).toBe("не работает"); expect(weak.verdict.rule).toBe("M6"); expect(weak.verdict.tone).toBe("bad");
  });
  it("G1: too little spend / days → «мало данных»; no target → «мало данных» with the reason", () => {
    expect(V.judgeUnit(unit("new", { spend: 100 }, 3), false, ctx).word).toBe("мало данных");
    const noT = V.judgeUnit(unit("x", { spend: 500, leads: 2 }), false, { today: TODAY, targetCents: null });
    expect(noT.word).toBe("мало данных"); expect(noT.reason).toMatch(/цель цены заявки не задана, а объявлений с заявками меньше трёх/);
  });
  it("price within target → «работает» (good); above → warn; more than twice → «не работает»", () => {
    expect(V.judgeUnit(unit("a", { spend: 500, leads: 1 }), false, { today: TODAY, targetCents: 10_000 })).toMatchObject({ word: "работает", tone: "good" });
    expect(V.judgeUnit(unit("b", { spend: 500, leads: 1 }), false, { today: TODAY, targetCents: 400 })).toMatchObject({ word: "работает", tone: "warn" });
    expect(V.judgeUnit(unit("c", { spend: 500, leads: 1 }), false, { today: TODAY, targetCents: 200 })).toMatchObject({ word: "не работает", tone: "bad" });
  });
  it("every reason has the money, the period and the source; «?» fits 240 characters", () => {
    const rows = V.judgeAll([unit("weak", { spend: 500 }), unit("good", { spend: 500, leads: 1 }), unit("g", { spend: 300, leads: 3 }, 14, "gg", "google")], ctx);
    for (const r of rows) {
      expect(r.verdict.reason).toMatch(/€/); expect(r.verdict.reason).toMatch(/дн/); expect(r.verdict.reason).toMatch(/по данным (Meta|Google)/);
      expect(r.verdict.more.length).toBeLessThanOrEqual(240);
    }
  });
  it("worst first; a unit with no spend in the window is not listed", () => {
    const rows = V.judgeAll([unit("good", { spend: 500, leads: 1 }), unit("weak", { spend: 500 }), { ...unit("old", { spend: 0, impr: 0 }), days: [] }], ctx);
    expect(rows.map((r) => r.id)).toEqual(["weak", "good"]);
    expect(V.countByWord(rows)).toEqual({ "работает": 1, "не работает": 1, "мало данных": 0 });
  });
});

describe("the list on the database", () => {
  it("Meta ads of HomeStory get a verdict by the target of the business; Polar has no cabinet and says so", async () => {
    await setTargets(u.owner, "homestory", { cplCents: 2000 });
    const rows = [];
    for (let n = 1; n <= 14; n++) {
      rows.push({ date: dayAgo(TODAY, n), business: "homestory" as const, campaignId: "c1", adsetId: "s1", adId: "weak", adName: "Слабое", campaignName: "Кампания", spendCents: 500, impressions: 500, clicks: 20, leads: 0 });
      rows.push({ date: dayAgo(TODAY, n), business: "homestory" as const, campaignId: "c1", adsetId: "s1", adId: "good", adName: "Хорошее", campaignName: "Кампания", spendCents: 500, impressions: 500, clicks: 20, leads: 1 });
    }
    await adRows(rows);
    const d = await L.loadAdVerdicts(u.owner, { business: "all", today: TODAY });
    const w = d.rows.find((r) => r.id === "weak")!;
    expect(w.verdict.word).toBe("не работает"); expect(w.verdict.rule).toBe("M6");
    expect(d.rows.find((r) => r.id === "good")!.verdict.word).not.toBe("не работает");
    const src = await S.adSources(["polar", "homestory"]);
    const polar = src.find((x) => x.business === "polar")!;
    expect(polar.state).toBe("none");
    expect(S.sourceLine(polar)).toMatch(/Polar рекламного кабинета нет/);
  });
  it("the list renders words, the «?» and the link only for «не работает»; an empty list says where the data comes from", async () => {
    const rows = V.judgeAll([unit("weak", { spend: 500 }), unit("good", { spend: 500, leads: 1 })], ctx);
    const html = renderToStaticMarkup(createElement(C.AdVerdictList, { rows, windowDays: 14, platform: "all", word: "all", hrefFor: () => "/ads", sources: [], lastDay: TODAY }));
    expect(html).toContain('data-testid="ad-verdicts"'); expect(html).toContain("Не работает"); expect(html).toContain("Работает");
    expect(html.match(/Открыть Ads Manager/g)?.length).toBe(1);
    expect(html).toMatch(/за 14 дн/);
    const empty = renderToStaticMarkup(createElement(C.AdVerdictList, { rows: [], windowDays: 14, platform: "all", word: "all", hrefFor: () => "/ads", sources: [{ business: "polar", state: "none", cabinets: [] }], lastDay: null }));
    expect(empty).toMatch(/Polar рекламного кабинета нет/); expect(empty).not.toContain("<table");
  });
});

describe("без цели: сравнение с серединой своих объявлений", () => {
  it("цена втрое выше середины → «не работает», дешевле → «работает», текст говорит «обычной»", async () => {
    const { judgeAll, medianCplCents } = await import("@/lib/ads/verdicts");
    const today = "2026-11-21";
    const unit = (id: string, spend: number, leads: number) => ({ id, name: id, campaignName: "c", platform: "meta" as const, business: "homestory" as const, groupKey: `g${id}`,
      days: Array.from({ length: 10 }, (_, i) => ({ date: `2026-11-${String(10 + i).padStart(2, "0")}`, spendCents: spend * 10, impressions: 2000, clicks: 40, leads: i < leads ? 1 : 0, frequency: 1.2 })) });
    const list = [unit("a", 1000, 10), unit("b", 1000, 9), unit("c", 1000, 8), unit("d", 3000, 2)];
    const med = medianCplCents(list, "2026-11-07", "2026-11-20");
    expect(med).toBeGreaterThan(0);
    const rows = judgeAll(list, { today, targetCents: med, targetSource: "median" });
    const d = rows.find((r) => r.id === "d")!;
    expect(d.verdict.word).toBe("не работает");
    expect(d.verdict.reason).toMatch(/обычн/);
    expect(rows.find((r) => r.id === "a")!.verdict.word).toBe("работает");
  });
});
