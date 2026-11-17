/**
 * M0-4: runs of ads analysis / SEO audit stuck in `running` longer than N minutes become `failed` and stop blocking a new run
 * (01-code-audit §6 п.11). A live run (younger than N) is left alone; done / queued rows are never touched.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsAnalysis: "ads-analysis", seoAudit: "seo-audit" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let ads: typeof import("@/lib/ads");
let stuck: typeof import("@/lib/ads/stuck");
let seo: typeof import("@/lib/seo/runs");
const D = () => dbm.db();
const S = () => dbm.schema;
const noDispatch = async () => undefined;
const ago = (min: number) => new Date(Date.now() - min * 60_000);
const sess = { userId: "00000000-0000-4000-8000-000000000001", businesses: ["polar", "homestory"] as ("polar" | "homestory")[] };

beforeAll(async () => { dbm = await import("@/lib/db"); ads = await import("@/lib/ads"); stuck = await import("@/lib/ads/stuck"); seo = await import("@/lib/seo/runs"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

const today = new Date().toISOString().slice(0, 10);
const adsRun = (status: string, createdAt: Date, dedupeKey: string | null = null) =>
  D().insert(S().adsAnalysisRuns).values({ business: "polar", periodFrom: today, periodTo: today, status, dedupeKey, createdAt }).returning().then((r) => r[0]);
const seoRun = (status: string, createdAt: Date, url = "https://demo.example/") =>
  D().insert(S().seoAuditRuns).values({ business: "polar", url, status, createdAt }).returning().then((r) => r[0]);

describe("failStuckRuns", () => {
  it("running older than the limit → failed with a human text; younger, queued, done and manual stay", async () => {
    const old = await adsRun("running", ago(45), "k-old"), young = await adsRun("running", ago(5), "k-young"), queued = await adsRun("queued", ago(300), "k-q"), done = await adsRun("done", ago(300), "k-d");
    const sOld = await seoRun("running", ago(31)), sYoung = await seoRun("running", ago(29), "https://other.example/"), sDone = await seoRun("done", ago(900), "https://third.example/");
    expect(await stuck.failStuckRuns()).toEqual({ ads: 1, seo: 1 });
    const st = async (t: any, id: string) => (await D().select().from(t).where(eq(t.id, id)))[0];
    const a = await st(S().adsAnalysisRuns, old.id);
    expect(a).toMatchObject({ status: "failed", dedupeKey: null }); expect(a.error).toMatch(/завис/); expect(a.finishedAt).toBeTruthy();
    expect((await st(S().adsAnalysisRuns, young.id)).status).toBe("running");
    expect((await st(S().adsAnalysisRuns, queued.id)).status).toBe("queued");
    expect((await st(S().adsAnalysisRuns, done.id)).status).toBe("done");
    expect((await st(S().seoAuditRuns, sOld.id)).status).toBe("failed");
    expect((await st(S().seoAuditRuns, sYoung.id)).status).toBe("running");
    expect((await st(S().seoAuditRuns, sDone.id)).status).toBe("done");
    expect(await stuck.failStuckRuns()).toEqual({ ads: 0, seo: 0 }); // idempotent
  });

  it("the limit is a parameter", async () => {
    await adsRun("running", ago(10));
    expect(await stuck.failStuckRuns({ minutes: 30 })).toEqual({ ads: 0, seo: 0 });
    expect(await stuck.failStuckRuns({ minutes: 5 })).toEqual({ ads: 1, seo: 0 });
  });
});

describe("a stuck run does not block a new one", () => {
  it("ads analysis: a 40-minute `running` run is failed and a fresh run is created instead of returning it", async () => {
    const key = `ads:polar:30:${today}`;
    const old = await adsRun("running", ago(40), key);
    const r = await ads.startAnalysis(sess, { business: "polar", days: 30, today, dispatch: noDispatch });
    expect(r.reused).toBe(false);
    expect(r.run.id).not.toBe(old.id);
    expect((await D().select().from(S().adsAnalysisRuns).where(eq(S().adsAnalysisRuns.id, old.id)))[0].status).toBe("failed");
  });

  it("ads analysis: a live `running` run (5 minutes) is still returned, no second run", async () => {
    const key = `ads:polar:30:${today}`;
    const live = await adsRun("running", ago(5), key);
    const r = await ads.startAnalysis(sess, { business: "polar", days: 30, today, dispatch: noDispatch });
    expect(r).toMatchObject({ reused: true });
    expect(r.run.id).toBe(live.id);
  });

  it("SEO audit: a stuck `running` audit of the same site does not return itself, a new one starts", async () => {
    const old = await seoRun("running", ago(60));
    const r = await seo.startSeoAudit(sess, { business: "polar", url: "https://demo.example" }, { dispatch: noDispatch });
    expect(r.reused).toBe(false);
    expect(r.run.id).not.toBe(old.id);
    const [{ n }] = (await D().execute(sql`select count(*)::int n from seo_audit_runs where status = 'failed'`)) as unknown as { n: number }[];
    expect(n).toBe(1);
  });
});
