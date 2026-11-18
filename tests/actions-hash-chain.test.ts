/** M3-10: the journal of cabinet actions is a hash chain — an edited or deleted row is found; a repeat after 429 does not double. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { setupActions, author, OWNER_ID } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/actions/service"), J: typeof import("@/lib/ads/actions/journal"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/actions/service"); J = await import("@/lib/ads/actions/journal");
  AP = await import("@/lib/approvals/service"); http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); });

async function three(id: (e: string) => string) {
  const a = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
  const b = await S.prepareAction(author(), { objectId: id("c1"), kind: "budget", budgetDailyCents: 1800 });
  const c = await S.prepareAction(author(), { objectId: id("a1"), kind: "pause" });
  return [a, b, c];
}

describe("hash chain", () => {
  it("an intact journal verifies; status changes do not break it", async () => {
    const { id } = await setupActions();
    const [a] = await three(id);
    await AP.decide({ userId: OWNER_ID }, a.approvalId, "approve");
    const r = await J.verifyChain();
    expect(r).toMatchObject({ ok: true, rows: 3 });
  });

  it("the database refuses edits of chained fields, deletions and backward status moves (M3 review: append-only)", async () => {
    const { id } = await setupActions();
    const [a, b] = await three(id);
    await expect(D().execute(sql`update ads_actions set after = '{"budgetDailyCents": 99999}'::jsonb where id = ${b.actionId}`)).rejects.toThrow();
    await expect(D().execute(sql`delete from ads_actions where id = ${b.actionId}`)).rejects.toThrow();
    await AP.decide({ userId: OWNER_ID }, a.approvalId, "approve");
    await expect(D().execute(sql`update ads_actions set status = 'queued' where id = ${a.actionId}`)).rejects.toThrow();
    await expect(D().execute(sql`update ads_actions set decided_by = ${b.actionId} where id = ${a.actionId}`)).rejects.toThrow();
    expect((await J.verifyChain()).ok).toBe(true);
  });

  it("a row edited by hand (budget «after» changed, guard switched off by a table owner) is found", async () => {
    const { id } = await setupActions();
    const [, b] = await three(id);
    await D().execute(sql`alter table ads_actions disable trigger ads_actions_guard`);
    try { await D().execute(sql`update ads_actions set after = '{"budgetDailyCents": 99999}'::jsonb where id = ${b.actionId}`); }
    finally { await D().execute(sql`alter table ads_actions enable trigger ads_actions_guard`); }
    const r = await J.verifyChain();
    expect(r.ok).toBe(false);
    expect(r.brokenAt).toMatchObject({ id: b.actionId, why: "hash" });
  });

  it("a deleted row breaks the link of the next one", async () => {
    const { id } = await setupActions();
    const [, b, c] = await three(id);
    await D().execute(sql`alter table ads_actions disable trigger ads_actions_guard`);
    try { await D().execute(sql`delete from ads_actions where id = ${b.actionId}`); }
    finally { await D().execute(sql`alter table ads_actions enable trigger ads_actions_guard`); }
    const r = await J.verifyChain();
    expect(r.brokenAt).toMatchObject({ id: c.actionId, why: "link" });
  });

  it("deleting the newest rows after a nightly check is found by the anchor (no link breaks at the tail)", async () => {
    const { id } = await setupActions();
    const [, , c] = await three(id);
    expect((await J.verifyChain()).ok).toBe(true); // nightly: anchor = c
    await D().execute(sql`alter table ads_actions disable trigger ads_actions_guard`);
    try { await D().execute(sql`delete from ads_actions where id = ${c.actionId}`); }
    finally { await D().execute(sql`alter table ads_actions enable trigger ads_actions_guard`); }
    const r = await J.verifyChain();
    expect(r).toMatchObject({ ok: false, brokenAt: { id: c.actionId, why: "tail" } });
  });

  it("canonical JSON does not depend on key order", () => {
    expect(J.canonical({ b: 1, a: { d: 2, c: [3, { y: 1, x: 2 }] } })).toBe(J.canonical({ a: { c: [3, { x: 2, y: 1 }], d: 2 }, b: 1 }));
  });
});

describe("meta rate limits on writes", () => {
  it("429 → one call, `failed`; BUC at 99 % after a successful write keeps it `ok`", async () => {
    const { server, id } = await setupActions();
    const p = await S.prepareAction(author(), { objectId: id("s1"), kind: "pause" });
    server.failNextWrite("429");
    await AP.decide({ userId: OWNER_ID }, p.approvalId, "approve");
    expect(server.posts()).toHaveLength(1);
    // a heavily loaded account answers a successful write with a high usage header: still ok, no exception
    const orig = server.fetch;
    http.setMetaFetch((async (u: URL | string | Request, init?: RequestInit) => {
      const r = await orig(u, init);
      if (init?.method !== "POST") return r;
      return new Response(await r.text(), { status: r.status, headers: { "content-type": "application/json", "x-business-use-case-usage": JSON.stringify({ "111": [{ call_count: 99, total_time: 10, estimated_time_to_regain_access: 5 }] }) } });
    }) as typeof fetch);
    const p2 = await S.prepareAction(author(), { objectId: id("a1"), kind: "pause" });
    const r = await AP.decide({ userId: OWNER_ID }, p2.approvalId, "approve");
    expect(r.settled).toBe("done");
    expect(server.posts()).toHaveLength(2);
  });
});
