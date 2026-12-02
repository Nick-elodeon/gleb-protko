/** M5-4: Meta Ad Library over a fake Graph: connect, weekly sync, baseline without a finding, a new-ads finding, a person keeps no text, rate limit stops. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { mkUsers, OWNER_ID } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), A: typeof import("@/lib/competitors/adlibrary/api"), St: typeof import("@/lib/competitors/store"), http: typeof import("@/lib/integrations/http");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];
const actor = { kind: "user" as const, id: OWNER_ID };
const TOKEN = "EAAB-test-token-0123456789abcdef";
let ads: object[] = [], fail: null | { code: number } = null, urls: string[] = [];
const fake = (async (url: string) => {
  urls.push(String(url));
  if (fail) return new Response(JSON.stringify({ error: { message: "limit", code: fail.code, type: "OAuthException" } }), { status: 400, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ data: ads }), { status: 200, headers: { "content-type": "application/json" } });
}) as never;
const ad = (id: string, page: string, body = "Ledus vanna Rīgā") => ({ id, page_id: page, page_name: "Miers", ad_creative_bodies: [body], ad_creative_link_titles: ["T"], ad_snapshot_url: `https://www.facebook.com/ads/archive/render_ad/?id=${id}&access_token=SECRET`, ad_delivery_start_time: "2026-11-01", languages: ["lv"] });

beforeAll(async () => { dbm = await import("@/lib/db"); A = await import("@/lib/competitors/adlibrary/api"); St = await import("@/lib/competitors/store"); http = await import("@/lib/integrations/http"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); await mkUsers(); ads = []; fail = null; urls = [];
  http.setMetaFetch(fake);
  const c = await St.addCompetitor("polar", { name: "Miers", domains: ["miers.lv"], kind: "business" } as never, actor);
  await St.addPage("polar", c.id, { platform: "meta", externalId: "111" } as never, actor);
  const p = await St.addCompetitor("polar", { name: "Blogger", domains: [], kind: "person" } as never, actor);
  await St.addPage("polar", p.id, { platform: "meta", externalId: "222" } as never, actor);
});
afterEach(() => http.setMetaFetch(null));

describe("ad library api", () => {
  it("no token: manual mode, nothing is called", async () => {
    expect((await A.syncAdLibrary("polar")).stopped).toBe("no_credential"); expect(urls.length).toBe(0);
  });
  it("sync is idempotent, the first run is a baseline, the second brings a finding; a person keeps no text; the token never lands in the data", async () => {
    await A.connectAdLibrary({ token: TOKEN, actor });
    ads = [{ ...ad("1", "111"), publisher_platforms: ["facebook", "instagram"], ad_creation_time: "2026-10-31T10:00:00+0000", ad_creative_link_captions: ["miers.lv"] }, { ...ad("9", "222", "private person text"), publisher_platforms: ["instagram"] }];
    const r1 = await A.syncAdLibrary("polar", { now: new Date("2026-11-09T05:00:00Z") });
    expect(r1.created).toBe(2); expect((await rows(sql`select 1 from competitor_events where kind = 'new_ads'`)).length).toBe(0);
    const person = await rows<{ text_untrusted: string; details: unknown }>(sql`select text_untrusted, details from ad_library_items where external_id = '9'`); expect(person[0]!.text_untrusted).toBe(""); expect(person[0]!.details).toEqual({});
    // радар: площадки, день создания и подпись ссылки бизнеса-конкурента сохраняются
    const biz = await rows<{ details: { platforms?: string[]; createdOn?: string; captions?: string[] } }>(sql`select details from ad_library_items where external_id = '1'`);
    expect(biz[0]!.details).toMatchObject({ platforms: ["facebook", "instagram"], createdOn: "2026-10-31", captions: ["miers.lv"] });
    const r1b = await A.syncAdLibrary("polar", { now: new Date("2026-11-09T06:00:00Z") }); expect(r1b.created).toBe(0); expect(r1b.updated).toBe(2);
    ads = [ad("1", "111"), ad("2", "111", "Jauns piedāvājums")];
    const r2 = await A.syncAdLibrary("polar", { now: new Date("2026-11-16T05:00:00Z") }); expect(r2.created).toBe(1);
    expect((await rows(sql`select 1 from competitor_events where kind = 'new_ads'`)).length).toBe(1);
    const dump = JSON.stringify(await rows(sql`select * from ad_library_items`)) + JSON.stringify(await rows(sql`select * from audit_log`));
    expect(dump).not.toContain(TOKEN); expect(dump).not.toContain("SECRET");
  });
  it("a rate-limit answer stops the run without an error state of the token", async () => {
    await A.connectAdLibrary({ token: TOKEN, actor });
    fail = { code: 4 };
    const r = await A.syncAdLibrary("polar", { now: new Date("2026-11-16T05:00:00Z") });
    expect(r.stopped).toBe("rate_limit"); expect((await A.currentAdLibrary())!.status).toBe("active");
  });
  it("a rejected token stops the run and marks the connection broken", async () => {
    await A.connectAdLibrary({ token: TOKEN, actor });
    fail = { code: 190 };
    expect((await A.syncAdLibrary("polar")).stopped).toBe("auth"); expect((await rows<{ status: string }>(sql`select status from integration_credentials where provider = 'meta_ad_library'`))[0]!.status).toBe("broken");
  });
});
