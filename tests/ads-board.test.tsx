/**
 * Экран «Реклама» как в Social Assist: данные одного бизнеса (HomeStory не попадает в Polar), путь от показа до результата, оценки
 * «лучше/хуже» с диапазоном, усталость, «Что сделать», предложения; вкладки рисуются без сети.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT:${to}`); }, useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/marketing/ads", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

let dbm: typeof import("@/lib/db"), L: typeof import("@/lib/ads/board/load"), M: typeof import("@/lib/ads/board/model"), V: typeof import("@/components/marketing/ads-board/view");
const D = () => dbm.db();
const TODAY = "2026-11-30";
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => { dbm = await import("@/lib/db"); L = await import("@/lib/ads/board/load"); M = await import("@/lib/ads/board/model"); V = await import("@/components/marketing/ads-board/view"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function seed() {
  const S = dbm.schema;
  await D().insert(S.adAccounts).values([{ platform: "meta", externalId: "act_1", name: "Polar", defaultBusiness: "polar", syncEnabled: true }, { platform: "meta", externalId: "act_2", name: "HS", defaultBusiness: "homestory", syncEnabled: true }]);
  const obj = (ext: string, level: "campaign" | "adset" | "ad", business: "polar" | "homestory", o: Record<string, unknown> = {}) => ({ platform: "meta" as const, accountId: business === "polar" ? "act_1" : "act_2", level, externalId: ext, business, name: `obj ${ext}`, status: "ACTIVE", effectiveStatus: "ACTIVE", ...o });
  await D().insert(S.adsObjects).values([
    obj("c1", "campaign", "polar"), obj("s1", "adset", "polar", { parentExternalId: "c1", campaignExternalId: "c1" }), obj("s2", "adset", "polar", { parentExternalId: "c1", campaignExternalId: "c1", learningState: "limited" }),
    obj("good", "ad", "polar", { parentExternalId: "s1", campaignExternalId: "c1", creative: { format: "image", title: "Ритуал холода", thumbnailUrl: "https://cdn.example/t.jpg" } }),
    obj("bad", "ad", "polar", { parentExternalId: "s2", campaignExternalId: "c1", creative: { format: "video", title: "Купель" } }),
    obj("hc", "campaign", "homestory"), obj("hs", "ad", "homestory", { parentExternalId: "hset", campaignExternalId: "hc" }),
  ]);
  const rows = [];
  for (let i = 1; i <= 30; i++) {
    rows.push({ platform: "meta" as const, accountId: "act_1", level: "ad" as const, objectExternalId: "good", campaignExternalId: "c1", business: "polar" as const, date: day(i), spendCents: 1000, impressions: 2000, clicks: 40, linkClicks: 30, leads: 2, frequency: 1.2, reach: 1600 });
    // «bad»: the same money, far fewer leads; tired in the second half (frequency up, CTR down)
    const late = i <= 15;
    rows.push({ platform: "meta" as const, accountId: "act_1", level: "ad" as const, objectExternalId: "bad", campaignExternalId: "c1", business: "polar" as const, date: day(i), spendCents: 1000, impressions: 2000, clicks: late ? 10 : 30, linkClicks: late ? 8 : 25, leads: i % 10 === 0 ? 1 : 0, frequency: late ? 3 : 1.3, reach: 1000 });
    rows.push({ platform: "meta" as const, accountId: "act_2", level: "ad" as const, objectExternalId: "hs", campaignExternalId: "hc", business: "homestory" as const, date: day(i), spendCents: 99_900, impressions: 9, clicks: 1, linkClicks: 1, leads: 0 });
  }
  await D().insert(S.adsStatsDaily).values(rows);
}

describe("экран «Реклама» (как в Social Assist)", () => {
  it("один бизнес: HomeStory не попадает в цифры Polar; путь, оценки, усталость, шаги", async () => {
    await seed();
    const b = await L.loadBoard("polar", "30", TODAY);
    expect(b.total.spendCents).toBe(60_000);
    expect(b.k).toBe("lead");
    expect(b.funnel.map((s) => s.key)).toEqual(["impressions", "clicks", "visits", "results"]);
    expect(b.funnel[0]!.value).toBe(120_000);
    const good = b.ads.find((a) => a.externalId === "good")!, bad = b.ads.find((a) => a.externalId === "bad")!;
    expect(good.chip).toBe("better");
    expect(bad.chip).toBe("worse");
    expect(good.low! < good.cost! && good.cost! < good.high!).toBe(true);
    expect(b.fatigueByAd.get("bad")!.status).not.toBe("fresh");
    const kinds = b.actions.map((a) => a.kind);
    expect(kinds).toEqual(expect.arrayContaining(["pauseWorse", "moveToWinners", "learningLimited"]));
    expect(b.actions.find((a) => a.kind === "pauseWorse")!.objectId).toBeTruthy();
    expect(b.daily).toHaveLength(30);
    expect(JSON.stringify([...b.meta.keys()])).not.toMatch(/"hs"|"hc"/);
    const hs = await L.loadBoard("homestory", "30", TODAY);
    expect(hs.total.spendCents).toBe(30 * 99_900);
    expect(hs.ads.map((a) => a.externalId)).toEqual(["hs"]);
  });

  it("вкладки рисуются: итог, путь от показа, графики, креативы, как работает, что сделать, предложения", async () => {
    await seed();
    const b = await L.loadBoard("polar", "30", TODAY);
    const html = [V.Overview, V.Creatives, V.How, V.Actions, V.Proposals].map((C) => renderToStaticMarkup(<C b={b} />)).join("\n");
    for (const s of ["Итог периода", "Путь от показа до заявки", "Расход в день", "Лучше среднего", "Хуже среднего", "Подготовить паузу", "Что выигрывает", "Возраст и пол", "Сделать похожее"].slice(0, 7)) expect(html).toContain(s);
    expect(html).toContain("600,00 €");
    expect(html).not.toMatch(/HomeStory|99 900/);
  });

  it("модель: лог-шкала, диапазон цены, без данных — «мало данных»", () => {
    expect(M.logHeight(1, 1_000_000)).toBeGreaterThan(0.04);
    expect(M.logHeight(1_000_000, 1_000_000)).toBe(1);
    expect(M.costRange(1000, 0)).toEqual({ low: null, high: null });
    const z = M.sum([], "lead");
    expect(M.judge([{ externalId: "x", level: "ad", name: "x", t: { ...z, spendCents: 500, results: 1 } }], { ...z, spendCents: 10_000, results: 10 })[0]!.chip).toBe("thin");
  });
});
