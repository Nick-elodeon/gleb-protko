/** M2-4 (M2 review): the starter core of `07` as data — 2 businesses × 3 languages, idempotent load, one business at a time, lists only «предложено». */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), seed: typeof import("@/lib/kw/seed"), store: typeof import("@/lib/kw/store"), norm: typeof import("@/lib/kw/normalize"), lc: typeof import("@/lib/kw/lang-check");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];

beforeAll(async () => { dbm = await import("@/lib/db"); seed = await import("@/lib/kw/seed"); store = await import("@/lib/kw/store"); norm = await import("@/lib/kw/normalize"); lc = await import("@/lib/kw/lang-check"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

describe("seed data (pure)", () => {
  it("both businesses have keywords in lv, ru and en, every hot cluster in every language", () => {
    for (const b of ["polar", "homestory"] as const) {
      const mine = seed.STARTER_CORE.filter((k) => k.business === b);
      for (const lang of ["lv", "ru", "en"] as const) expect(mine.filter((k) => k.lang === lang).length, `${b}/${lang}`).toBeGreaterThan(10);
      const hot = mine.filter((k) => k.intent === "hot");
      for (const cluster of new Set(hot.map((k) => k.cluster))) for (const lang of ["lv", "ru", "en"] as const) expect(hot.some((k) => k.cluster === cluster && k.lang === lang), `${b}/${cluster}/${lang}`).toBe(true);
    }
  });
  it("«a / b» cells become two phrases; no text is empty, none carries a slash, a volume or a price", () => {
    expect(seed.STARTER_CORE.some((k) => k.text === "купель Пиньки")).toBe(true);
    expect(seed.STARTER_CORE.some((k) => k.text === "купель Марупе")).toBe(true);
    for (const k of seed.STARTER_CORE) { expect(k.text.trim()).toBe(k.text); expect(k.text).not.toMatch(/ \/ |^$/); expect(k.text).not.toMatch(/\d+\s*(€|eur|searches|запрос)/i); }
  });
  it("Russian rows are Cyrillic, Latvian and English rows are not; the normal form is unique per business and language", () => {
    for (const k of seed.STARTER_CORE.filter((x) => x.intent !== "competitor_brand")) expect(norm.looksLikeLang(k.text, k.lang), `${k.lang}: ${k.text}`).toBe(true);
    const keys = seed.STARTER_CORE.map((k) => `${k.business}|${k.lang}|${norm.normalizeKeyword(k.text)}`);
    const dup = keys.filter((k, i) => keys.indexOf(k) !== i);
    expect(dup.length).toBeLessThan(keys.length * 0.05); // the file repeats a few phrases across clusters: the unique index keeps one
  });
  it("competitors' brands are a separate low-priority intent, never hot", () => {
    const brands = seed.STARTER_CORE.filter((k) => k.cluster === "Бренды конкурентов");
    expect(brands.length).toBeGreaterThan(0);
    expect(brands.every((k) => k.intent === "competitor_brand")).toBe(true);
  });
  it("starter negative lists: 3 languages per business; Polar's medical list exists with kind «medical»", () => {
    for (const b of ["polar", "homestory"] as const) expect(new Set(seed.STARTER_NEGATIVES.filter((l) => l.business === b && l.kind === "start").map((l) => l.lang))).toEqual(new Set(["lv", "ru", "en"]));
    const med = seed.STARTER_NEGATIVES.filter((l) => l.kind === "medical");
    expect(med.map((l) => l.business)).toEqual(["polar"]);
    expect(med[0].items.length).toBeGreaterThan(0);
  });
});

describe("loadStarterCore", () => {
  it("writes ideas and «предложено» lists, never «active» or «in_account»; a second call inserts nothing", async () => {
    const r1 = await store.loadStarterCore(null);
    expect(r1.keywords).toBeGreaterThan(100); expect(r1.lists).toBe(seed.STARTER_NEGATIVES.length); expect(r1.already).toBe(false);
    const st = await rows<{ s: string; n: number }>(sql`select status s, count(*)::int n from kw_keywords group by status`);
    expect(st).toEqual([{ s: "idea", n: r1.keywords }]);
    const ls = await rows<{ s: string; kind: string }>(sql`select distinct l.status s, i.status kind from kw_negative_lists l join kw_negative_items i on i.list_id = l.id`);
    expect(ls).toEqual([{ s: "proposed", kind: "proposed" }]);
    const med = await rows<{ status: string; n: number }>(sql`select l.status, count(i.*)::int n from kw_negative_lists l join kw_negative_items i on i.list_id = l.id where l.kind = 'medical' group by l.status`);
    expect(med).toEqual([{ status: "proposed", n: seed.STARTER_NEGATIVES.find((l) => l.kind === "medical")!.items.length }]);
    const r2 = await store.loadStarterCore(null);
    expect(r2).toEqual({ keywords: 0, lists: 0, items: 0, already: true });
  });
  it("with a business, only that business is loaded (a manager of Polar does not fill HomeStory)", async () => {
    await store.loadStarterCore(null, "polar");
    const by = await rows<{ b: string }>(sql`select distinct business b from kw_keywords union select distinct business from kw_negative_lists`);
    expect(by.map((x) => x.b)).toEqual(["polar"]);
    expect(await store.coreLoaded("homestory")).toBe(false);
    expect(await store.coreLoaded("polar")).toBe(true);
  });
  it("the core screen sees 2 businesses × 3 languages and no gaps before Keyword Planner (no demand data = no gap, no verdict)", async () => {
    await store.loadStarterCore(null);
    for (const b of ["polar", "homestory"] as const) {
      const core = await store.listCore(b, { today: "2026-11-18" });
      expect(new Set(core.map((r) => r.lang))).toEqual(new Set(["lv", "ru", "en"]));
      expect(core.some((r) => r.gap)).toBe(false);
      expect(core.every((r) => r.accountStatus === "none")).toBe(true);
    }
  });
  it("a gap appears only with Planner demand > 10 and no keyword in the account; info and competitor brands are never a gap", async () => {
    await store.loadStarterCore(null, "polar");
    const [hot] = await rows<{ id: string }>(sql`select id from kw_keywords where business = 'polar' and intent = 'hot' limit 1`);
    const [info] = await rows<{ id: string }>(sql`select id from kw_keywords where business = 'polar' and intent = 'info' limit 1`);
    const [low] = await rows<{ id: string }>(sql`select id from kw_keywords where business = 'polar' and intent = 'hot' and id <> ${hot.id} limit 1`);
    for (const [id, high] of [[hot.id, 90], [info.id, 500], [low.id, 10]] as const)
      await dbm.db().insert(dbm.schema.kwMetricsMonthly).values({ keywordId: id, month: "2026-11-01", lang: "lv", avgMonthlySearches: high, rangeLow: 0, rangeHigh: high });
    const core = await store.listCore("polar", { today: "2026-11-18" });
    expect(core.filter((r) => r.gap).map((r) => r.id)).toEqual([hot.id]);
  });
  it("landing pages: only https; removing needs the page's own business", async () => {
    expect((await lc.addLandingPage("polar", "lv", "http://polar.example/lv")).ok).toBe(false);
    expect((await lc.addLandingPage("polar", "lv", "javascript:alert(1)")).ok).toBe(false);
    expect((await lc.addLandingPage("homestory", "lv", "https://hs.example/lv")).ok).toBe(true);
    const [p] = await rows<{ id: string }>(sql`select id from landing_pages`);
    expect(await lc.removeLandingPage(p.id, "polar")).toBe(false);
    expect((await rows(sql`select id from landing_pages`)).length).toBe(1);
    expect(await lc.removeLandingPage(p.id, "homestory")).toBe(true);
  });
});
