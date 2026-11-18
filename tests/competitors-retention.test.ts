/** M5-7: 12 months of metadata, 90 days of thumbnails and raw answers; thumbnails only after «no people»; a person keeps a link only. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkUsers, OWNER_ID } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), Ret: typeof import("@/lib/competitors/retention"), M: typeof import("@/lib/competitors/adlibrary/manual"), St: typeof import("@/lib/competitors/store"), stg: typeof import("@/lib/storage");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
const actor = { kind: "user" as const, id: OWNER_ID };
const NOW = new Date("2026-11-18T09:00:00Z");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
let compId = "", personId = "";

beforeAll(async () => { dbm = await import("@/lib/db"); Ret = await import("@/lib/competitors/retention"); M = await import("@/lib/competitors/adlibrary/manual"); St = await import("@/lib/competitors/store"); stg = await import("@/lib/storage"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); await mkUsers();
  compId = (await St.addCompetitor("polar", { name: "Miers", domains: ["miers.lv"], kind: "business" } as never, actor)).id;
  personId = (await St.addCompetitor("polar", { name: "Blogger", domains: [], kind: "person" } as never, actor)).id;
});

describe("thumbnails", () => {
  it("not without the «no people» confirmation, not for a person, only images; 90 days expiry", async () => {
    const it = await M.addObservation("polar", { competitorId: compId, text: "Ledus vanna Rīgā jau rīt", url: "https://www.facebook.com/ads/library/?id=1" }, actor, NOW);
    await expect(M.attachThumbnail("polar", it.id, JPEG, { noPeopleConfirmed: false, actor, now: NOW })).rejects.toThrow(/нет людей/);
    await expect(M.attachThumbnail("polar", it.id, Buffer.from("not an image"), { noPeopleConfirmed: true, actor, now: NOW })).rejects.toThrow(/JPEG/);
    await M.attachThumbnail("polar", it.id, JPEG, { noPeopleConfirmed: true, actor, now: NOW });
    const [r] = await rows<{ media_key: string; media_expires_at: string }>(sql`select media_key, media_expires_at from ad_library_items where id = ${it.id}`);
    expect(r.media_key).toBeTruthy(); expect(new Date(r.media_expires_at).getTime() - NOW.getTime()).toBe(90 * 86_400_000);
    const p = await M.addObservation("polar", { competitorId: personId, text: "secret text", url: "https://www.facebook.com/ads/library/?id=2" }, actor, NOW);
    expect(p.textUntrusted).toBe(""); expect(p.snapshotUrl).toContain("facebook.com");
    await expect(M.attachThumbnail("polar", p.id, JPEG, { noPeopleConfirmed: true, actor, now: NOW })).rejects.toThrow(/только ссылку/);
  });
});

describe("retention job", () => {
  it("deletes thumbnails after 90 days, raw answers after 90 days, metadata after 12 months; keeps younger data", async () => {
    const it = await M.addObservation("polar", { competitorId: compId, text: "Ledus vanna Rīgā jau rīt", url: "https://www.facebook.com/ads/library/?id=1" }, actor, new Date("2026-08-01T09:00:00Z"));
    await M.attachThumbnail("polar", it.id, JPEG, { noPeopleConfirmed: true, actor, now: new Date("2026-08-01T09:00:00Z") });
    const [kw] = await dbm.db().insert(dbm.schema.kwKeywords).values({ business: "polar", lang: "lv", text: "k", normalized: "k", watchSerp: true }).returning();
    await stg.putObject("serp/2026-08/raw1.json", Buffer.from("{}"), "application/json");
    const snap = async (day: string, raw: string | null) => (await dbm.db().insert(dbm.schema.serpSnapshots).values({ business: "polar", keywordId: kw!.id, day, slot: "morning", location: "Riga", lang: "lv", provider: "dataforseo", rawKey: raw }).returning())[0]!;
    const s90 = await snap("2026-08-10", "serp/2026-08/raw1.json"), sNew = await snap("2026-11-10", null), sOld = await snap("2025-10-01", null);
    await dbm.db().insert(dbm.schema.serpItems).values([{ business: "polar", snapshotId: s90.id, keywordId: kw!.id, day: "2026-08-10", block: "ad_top", position: 1, domain: "miers.lv" }, { business: "polar", snapshotId: sOld.id, keywordId: kw!.id, day: "2025-10-01", block: "ad_top", position: 1, domain: "miers.lv" }] as never);
    const r = await Ret.runCompetitorRetention(NOW);
    expect(r.thumbs).toBe(1); expect(r.rawFiles).toBeGreaterThanOrEqual(1);
    const [a] = await rows<{ media_key: string | null }>(sql`select media_key from ad_library_items where id = ${it.id}`); expect(a.media_key).toBeNull();
    const left = (await rows<{ id: string }>(sql`select id from serp_snapshots`)).map((x) => x.id);
    expect(left).toContain(s90.id); expect(left).toContain(sNew.id); expect(left).not.toContain(sOld.id);
    expect((await rows(sql`select 1 from serp_items where day = '2025-10-01'`)).length).toBe(0);
    expect((await rows(sql`select 1 from serp_items where day = '2026-08-10'`)).length).toBe(1);
    expect((await rows(sql`select raw_key from serp_snapshots where id = ${s90.id}`))[0]).toMatchObject({ raw_key: null });
  });
  it("an ad older than 12 months goes; purgeAdLibrary removes a competitor's items on request and journals it", async () => {
    await M.addObservation("polar", { competitorId: compId, text: "old ad text here ok", seenOn: "2025-09-01" }, actor, new Date("2025-09-01T09:00:00Z"));
    await M.addObservation("polar", { competitorId: compId, text: "fresh ad text here ok", seenOn: "2026-11-01" }, actor, NOW);
    const r = await Ret.runCompetitorRetention(NOW); expect(r.adItems).toBe(1);
    expect(await Ret.purgeAdLibrary("polar", { competitorId: compId, actor })).toBe(1);
    expect((await rows(sql`select 1 from ad_library_items`)).length).toBe(0);
    expect((await rows(sql`select 1 from audit_log where entity_type = 'ad_library_purge'`)).length).toBe(1);
  });
});
