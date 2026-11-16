/** Review 5b (package F): an ads upload never overwrites or moves rows of another brand; the A/B minimum of data cannot be lowered. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsAnalysis: "ads-analysis", seoAudit: "seo-audit" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let ads: typeof import("@/lib/ads");
let owner: import("@/lib/auth").Session;
const D = () => dbm.db();
const S = () => dbm.schema;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); ads = await import("@/lib/ads");
  await import("@/lib/content/rules");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetAiDb();
  await D().execute(sql`truncate lab_items, lab_measurements, lab_reports, lab_bindings, approvals, posts, media_insights, ads_ad_daily restart identity cascade`);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  owner = await auth.sessionFromUser(o);
});

describe("review 5b: ads import across brands", () => {
  it("the same manual ad names in another brand do not overwrite or move the first brand's rows", async () => {
    const day = ymd(Date.now() - 86_400_000);
    const n = ads.normalizeRow({ date: day, campaignName: "Весна", adName: "Объявление 1", spend: "15" });
    if ("problem" in n) throw new Error(n.problem);
    expect(await ads.importAdRows([n.row], { business: "polar" })).toMatchObject({ inserted: 1 });
    const other = { ...n.row, spendCents: 99_900 };
    const r = await ads.importAdRows([other], { business: "homestory" });
    expect(r).toMatchObject({ inserted: 0, updated: 0, conflicts: 1 });
    const rows = await D().select().from(S().adsAdDaily);
    expect(rows).toHaveLength(1);
    expect(rows[0].business).toBe("polar");
    expect(rows[0].spendCents).toBe(1500);
    // same brand and «без бренда» (owner of both) still update
    expect(await ads.importAdRows([{ ...n.row, spendCents: 2000 }], { business: "polar" })).toMatchObject({ updated: 1 });
    expect(await ads.importAdRows([{ ...n.row, spendCents: 2100 }], { business: null })).toMatchObject({ updated: 1 });
    const [after] = await D().select().from(S().adsAdDaily).where(eq(S().adsAdDaily.adId, n.row.adId));
    expect(after).toMatchObject({ business: "polar", spendCents: 2100 });
  });
});

describe("review 5b: content A/B minimum of data", () => {
  it("minReach below the default is raised to the default", async () => {
    const { createContentExperiment } = await import("@/lib/lab/content-ab");
    const { abDefaults } = await import("@/lib/lab/content-ab-core");
    const item = await createContentExperiment(owner, { title: "Крюк", business: "polar", change: "hook", metric: "reach", minReach: 1 } as never);
    const [row] = await D().select().from(S().labItems).where(eq(S().labItems.id, item.id));
    expect((row.data as { content_ab: { min_reach: number } }).content_ab.min_reach).toBe(abDefaults("reach").minReach);
    const big = await createContentExperiment(owner, { title: "Крюк 2", business: "polar", change: "cover", metric: "reach", minReach: 5000 } as never);
    const [row2] = await D().select().from(S().labItems).where(eq(S().labItems.id, big.id));
    expect((row2.data as { content_ab: { min_reach: number } }).content_ab.min_reach).toBe(5000);
  });
});
