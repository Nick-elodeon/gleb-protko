/** П7 (03-spec §10.2): на /ads нет суммы «заявок» Meta + Google и нет блока «По данным объявлений» (двойной учёт) при `ui.owner_v2`. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { seedUsers, apiRow, mkDeal, dayAgo } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

const TODAY = "2026-11-18";
let dbm: typeof import("@/lib/db"); let N: typeof import("@/lib/numbers"); let repo: typeof import("@/lib/ads/repo"); let V: typeof import("@/lib/marketing/verdict");
let u: Awaited<ReturnType<typeof seedUsers>>;
beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); repo = await import("@/lib/ads/repo"); V = await import("@/lib/marketing/verdict"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); u = await seedUsers(); });

const page = readFileSync("src/app/(app)/ads/page.tsx", "utf8");

describe("/ads: Meta and Google are never added up", () => {
  it("«заявки» of the headline are the CRM ones; the cabinets' own counts stay apart and are not their sum", async () => {
    for (let n = 10; n >= 1; n--) await apiRow(dayAgo(TODAY, n), "polar", "m1", { spend: 10, leads: 4 });
    await dbm.db().execute(sql`insert into ads_stats_daily (platform, account_id, level, object_external_id, campaign_external_id, business, date, source, spend_cents, currency, impressions, clicks, leads, platform_results)
      values ('google', 'g_t', 'campaign', 'g1', 'g1', 'polar', ${dayAgo(TODAY, 3)}, 'api', 1000, 'EUR', 5000, 100, 70, 70)`);
    for (let i = 0; i < 3; i++) await mkDeal("polar", { source: "meta_lead", campaign: "m1", at: dayAgo(TODAY, 4) });
    const h = await N.adsHeadline(repo.adScope(u.owner, "polar"), N.resolveRange("30d", TODAY, "yesterday"));
    expect(h.platform.meta.value).toBe(40); expect(h.platform.google.value).toBe(70);
    expect(h.leads.value).toBe(3); // CRM
    const cells = V.headlineCells(h, new Date(`${TODAY}T12:00:00Z`));
    const leadsCell = cells.find((c) => c.n.label === "Заявки с рекламы")!;
    expect(leadsCell.n.value).toBe("3");
    expect(leadsCell.n.value).not.toBe("110"); // 40 + 70
    expect(h.spend.value).toBe(10 * 1000 + 1000); // spend of both cabinets is money and is added; results are not
  });
  it("the page takes its numbers from adsHeadline, labels the cabinets' counts and does not sum leads of campaigns", () => {
    expect(page).toContain("adsHeadline(scope, range)");
    expect(page).toContain("не складываем");
    expect(page).not.toMatch(/leads:\s*s\.leads\s*\+\s*c\.leads,\s*clicks/); // the old reduce that summed Meta + Google into «Заявки и переписки»
    expect(page).not.toContain("Заявки и переписки");
    expect(page).not.toContain("Meta Ads: данные обновляются");
  });
  it("with ui.owner_v2 the «По данным объявлений» block is not rendered (its own branch has no Kpis, Actions, CampaignsTable)", () => {
    const v2 = page.slice(page.indexOf("{v2 ? ("), page.indexOf(") : !hasData")).replace(/\/\/.*$/gm, "");
    expect(v2.length).toBeGreaterThan(50);
    expect(v2).not.toMatch(/<Kpis|<Actions|<CampaignsTable|По данным объявлений/);
    expect(v2).toContain("в итог не входит");
  });
  it("the owner has no second row of tabs behind the flag, and the redirected tabs are gone", () => {
    const layout = readFileSync("src/app/(app)/ads/layout.tsx", "utf8"); const tabs = readFileSync("src/components/ads/tabs.tsx", "utf8");
    expect(layout).toMatch(/hideRow = features\["ui\.owner_v2"\] === true && s\.role === "owner"/);
    expect(layout).toContain("{!hideRow && <AdsTabs");
    expect(tabs).toContain('"/ads/ads", "/ads/history"');
  });
});
