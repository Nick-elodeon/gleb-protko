/** П7 (03-spec §10.2): «Итог» рекламы при `ui.owner_v2`: вердикт, строка «потрачено → заявки» с периодом и источником, без жёлтых плашек. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, apiRow, mkDeal, dayAgo } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

const TODAY = "2026-11-18";
let dbm: typeof import("@/lib/db"); let sum: typeof import("@/lib/marketing/summary"); let scope: typeof import("@/lib/marketing/scope"); let per: typeof import("@/lib/marketing/period");
let flags: typeof import("@/lib/auth/flags"); let view: typeof import("@/components/marketing/overview-view"); let N: typeof import("@/lib/numbers"); let repo: typeof import("@/lib/ads/repo");
let V: typeof import("@/lib/marketing/verdict");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); sum = await import("@/lib/marketing/summary"); scope = await import("@/lib/marketing/scope"); per = await import("@/lib/marketing/period"); flags = await import("@/lib/auth/flags"); view = await import("@/components/marketing/overview-view"); N = await import("@/lib/numbers"); repo = await import("@/lib/ads/repo"); V = await import("@/lib/marketing/verdict"); });
afterAll(async () => { await dbm.closeDb(); });

async function seed(leads: number, spend = 12.34, days = 14) {
  for (let n = days; n >= 1; n--) await apiRow(dayAgo(TODAY, n), "polar", "c1", { spend, clicks: 20, leads: 3 });
  for (let i = 0; i < leads; i++) await mkDeal("polar", { source: "meta_lead", campaign: "c1", at: dayAgo(TODAY, 2 + (i % 8)) });
}
beforeEach(async () => { await resetDb(); flags.clearFeatureFlagCache(); u = await seedUsers(); });

async function render(v2: boolean) {
  const ms = scope.resolveMarketingScope(u.owner, "polar", undefined);
  const params = per.parseParams({});
  const data = await sum.loadOverview(u.owner, ms, params, TODAY);
  const headline = await N.adsHeadline(repo.adScope(u.owner, "polar"), N.resolveRange(params.p, TODAY, "yesterday"));
  return { data, headline, html: renderToStaticMarkup(createElement(view.OverviewView, { data, v2, headline, now: new Date(`${TODAY}T12:00:00Z`) })) };
}

describe("«Итог» при ui.owner_v2", () => {
  it("one verdict sentence with spend and leads, and the numbers line with period and source", async () => {
    await seed(6);
    const { html } = await render(true);
    expect(html).toContain('data-testid="ads-verdict"');
    expect(html).toMatch(/За 04\.11–17\.11 потрачено 172,76 €, 6 заявок по 28,79 €/);
    expect(html).toContain('data-testid="ads-numbers-line"');
    expect(html).toContain("Потрачено на рекламу"); expect(html).toContain("Заявки с рекламы"); expect(html).toContain("Цена заявки");
    expect(html).toContain("04.11–17.11 · кабинеты Meta и Google, без НДС");
    expect(html).toContain("04.11–17.11 · сделки в CRM с меткой рекламы");
    expect(html).toContain("→");
  });
  it("no yellow plaques: no warn background anywhere; the rest is folded under «Подробнее» with a single «?»", async () => {
    await seed(1, 12.34, 3); // few data and few leads: the old screen showed a warn strip «Мало данных»
    const { html } = await render(true);
    expect(html).not.toMatch(/bg-warn/); expect(html).not.toMatch(/border-warn/);
    expect(html).not.toContain("Мало данных:");
    expect(html).toContain("<details"); expect(html).toContain("Подробнее");
    expect(html.match(/aria-label="Как считаем"/g)?.length).toBe(1);
    expect(html).toContain("Цену заявки назовём от 5 заявок");
  });
  it("the old screen keeps its strips when the flag is off", async () => {
    await seed(1, 12.34, 3);
    const { html } = await render(false);
    expect(html).toContain("Мало данных:"); expect(html).not.toContain('data-testid="ads-verdict"');
  });
  it("no jargon from the glossary in the owner's «Итог»", async () => {
    await seed(6);
    const { html } = await render(true);
    const visible = html.replace(/<[^>]+>/g, " ");
    for (const w of ["CTR", "CPL", "ROAS", "лид", "креатив"]) expect(visible).not.toContain(w);
  });
  it("verdict wording: no spend, no leads, few leads, over and within target", () => {
    const mk = (spend: number, leads: number, cost: number | null) => {
      const period = { from: "2026-11-05", to: "2026-11-17", label: "05.11–17.11" };
      const spendN = { value: spend, unit: "eur" as const, period, source: "s", scope: "polar" };
      const leadsN = { value: leads, unit: "count" as const, period, source: "l", scope: "polar" };
      return { spend: spendN as never, leads: leadsN, cost: { ...spendN, value: cost } };
    };
    expect(V.adsVerdict(mk(0, 0, null)).text).toContain("данных нет");
    expect(V.adsVerdict(mk(10000, 0, null))).toMatchObject({ tone: "warn" });
    expect(V.adsVerdict(mk(10000, 2, null)).text).toContain("2 заявки");
    expect(V.adsVerdict(mk(10000, 5, 2000), { targetCents: 1500 })).toMatchObject({ tone: "warn" });
    expect(V.adsVerdict(mk(10000, 5, 2000), { targetCents: 2500 })).toMatchObject({ tone: "ok" });
    expect(V.staleLabel("2026-11-15", new Date("2026-11-18T12:00:00Z"))).toBe("данные от 15.11");
    expect(V.staleLabel("2026-11-17", new Date("2026-11-18T12:00:00Z"))).toBeNull();
  });
});
