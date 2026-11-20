/**
 * Backtest паузы на настоящих строках `ads_stats_daily` и сделках CRM: загрузчик, цели по датам, подтверждение трекинга,
 * кэш в settings. Чистые правила проверены в `ads-backtest.test.ts`.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { metricsOf } from "@/lib/ads/backtest/engine";

useTestEnv();

let dbm: typeof import("@/lib/db");
let load: typeof import("@/lib/ads/backtest/load");
let seed: typeof import("./helpers/seed");
let u: Awaited<ReturnType<(typeof import("./helpers/seed"))["seedUsers"]>>;
const TODAY = "2026-11-21";

beforeAll(async () => { dbm = await import("@/lib/db"); load = await import("@/lib/ads/backtest/load"); seed = await import("./helpers/seed"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seed.seedUsers(); });

/** 41 день данных (до вчера): день i = TODAY − 41 + i. */
const at = (i: number) => seed.dayAgo(TODAY, 41 - i);
async function campaign(id: string, o: { dealsFrom?: number } = {}) {
  for (let i = 0; i <= 40; i++) await seed.apiRow(at(i), "homestory", id, { spend: 20, clicks: 20, impressions: 2000 });
  await dbm.db().execute(sql`insert into marketing_tracking_confirmations (business, platform, campaign_id, confirmed, set_at) values ('homestory', 'meta', ${id}, true, ${`${at(0)}T00:00:00Z`})`);
  if (o.dealsFrom !== undefined) for (let i = o.dealsFrom; i <= 40; i += 5) await seed.mkDeal("homestory", { source: "meta_lead", campaign: id, at: at(i) });
}

describe("loadHistory + runPauseBacktest на данных из базы", () => {
  it("кампания без заявок — «верно», с заявкой на неделе после срабатывания — «хуже»; цель берётся из «Целей»", async () => {
    await seed.setTargets(u.owner, "homestory", { cplCents: 3000 }, at(0));
    await campaign("m1");
    await campaign("m3", { dealsFrom: 12 });
    const r = await load.computePauseBacktest("homestory", TODAY);
    expect(r).toMatchObject({ targetKnown: true, historyDays: 41, from: at(0), to: at(40) });
    const m1 = r.cases.filter((c) => c.objectId === "m1").map((c) => [c.date, c.rule, c.outcome]);
    expect(m1).toEqual([[at(8), "G2", "right"], [at(22), "G2", "right"], [at(36), "G2", "pending"]]);
    expect(r.cases.filter((c) => c.objectId === "m3").map((c) => [c.date, c.outcome])).toEqual([[at(8), "worse"]]);
    const g2 = metricsOf(r.cases.filter((c) => c.rule === "G2"));
    expect(g2).toMatchObject({ n: 3, right: 2, worse: 1, pending: 1, wouldHaveSavedCents: 2 * 7 * 2000, lostLeads: 1 });
    expect(g2.precision).toBeCloseTo(2 / 3, 3);
    // объявления этих кампаний тоже «не работают» по вердикту (заявок по данным платформы нет): это отдельные случаи правила «вердикт»
    expect(r.cases.some((c) => c.rule === "verdict" && c.level === "ad")).toBe(true);
  });

  it("без цели цены заявки правила G2/M6 молчат: честный пустой отчёт, а не выдумка", async () => {
    await campaign("m1");
    const r = await load.computePauseBacktest("homestory", TODAY);
    expect(r).toMatchObject({ n: 0, targetKnown: false, precision: null });
  });

  it("без подтверждённого трекинга «0 заявок» не считается поводом (как в живых правилах)", async () => {
    await seed.setTargets(u.owner, "homestory", { cplCents: 3000 }, at(0));
    await campaign("m1");
    await dbm.db().execute(sql`delete from marketing_tracking_confirmations`);
    const r = await load.computePauseBacktest("homestory", TODAY);
    expect(r.cases.filter((c) => c.rule === "G2")).toEqual([]); // G2 живёт заявками CRM и без подтверждения молчит
    expect(r.cases.some((c) => c.rule === "verdict")).toBe(true); // вердикт по данным платформы от трекинга не зависит
  });

  it("истории нет — ноль дней, а не ошибка; чужой бизнес не подмешивается", async () => {
    await seed.setTargets(u.owner, "homestory", { cplCents: 3000 }, at(0));
    await campaign("m1");
    expect(await load.computePauseBacktest("polar", TODAY)).toMatchObject({ historyDays: 0, n: 0, from: null });
  });

  it("кэш: за сутки не пересчитываем, старый (другой версии или старше суток) пересчитываем", async () => {
    await seed.setTargets(u.owner, "homestory", { cplCents: 3000 }, at(0));
    await campaign("m1");
    const now = new Date(`${TODAY}T09:00:00Z`);
    const a = await load.getPauseBacktest("homestory", now);
    await dbm.db().execute(sql`delete from ads_stats_daily`); // данные пропали, а кэш свежий — отдаёт прежнее
    expect(a.n).toBeGreaterThan(0);
    expect((await load.getPauseBacktest("homestory", new Date(now.getTime() + 3_600_000))).n).toBe(a.n);
    expect((await load.getPauseBacktest("homestory", new Date(now.getTime() + 30 * 3_600_000))).n).toBe(0);
  });
});
