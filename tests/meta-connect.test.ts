/** M1-1: the owner enters the Meta token; checks, storage, rotation, redaction, rights, notifications once. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { debugOk, TOKEN, ACCOUNTS } from "./fixtures/meta/fake";
import { mkUsers, OWNER_ID, sess, useMeta } from "./meta-setup";

useTestEnv();
// S1: these tests are about other things; the owner there has no 2FA, so the legacy "no 2FA = passes" is asked for explicitly.
vi.mock("@/lib/auth/totp", async (orig) => { const m = await orig<typeof import("@/lib/auth/totp")>(); return { ...m, requireStepUp: (s: { userId: string }, o: Parameters<typeof m.requireStepUp>[1] = {}) => m.requireStepUp(s, { require2fa: false, ...o }) }; });
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), auth: typeof import("@/lib/auth"), C: typeof import("@/lib/integrations/meta/connect"), A: typeof import("@/lib/integrations/meta/accounts"), http: typeof import("@/lib/integrations/http");
const D = () => dbm.db();
const ACTOR = { kind: "user", id: OWNER_ID } as const;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];

beforeAll(async () => { dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); C = await import("@/lib/integrations/meta/connect"); A = await import("@/lib/integrations/meta/accounts"); http = await import("@/lib/integrations/http"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await mkUsers(); });
afterEach(() => { http.setMetaFetch(null); vi.restoreAllMocks(); });

describe("connect", () => {
  it("stores the token encrypted with a hint, lists the cabinets, seeds the prefix rules; the token never comes back", async () => {
    const meta = await useMeta();
    const r = await C.connectMetaAds({ token: TOKEN, actor: ACTOR });
    expect(r.accounts.map((a) => a.externalId)).toEqual(["act_111", "act_222"]);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
    expect(r.credential.secretHint).toBe("…TAIL");
    const [c] = await rows<{ secret_cipher: string; status: string }>(sql`select secret_cipher, status from integration_credentials where provider = 'meta_ads'`);
    expect(c.secret_cipher).not.toContain("EAAB"); expect(c.status).toBe("active");
    const accs = await rows<{ external_id: string; sync_enabled: boolean; default_business: string | null }>(sql`select external_id, sync_enabled, default_business from ad_accounts order by external_id`);
    expect(accs).toEqual([{ external_id: "act_111", sync_enabled: false, default_business: null }, { external_id: "act_222", sync_enabled: false, default_business: null }]);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ad_binding_rules`))[0].n).toBe(2);
    expect(meta.calls.every((x) => x.path === "debug_token" || x.path === "me/adaccounts")).toBe(true);
    const audit = JSON.stringify(await rows(sql`select changes from audit_log`));
    expect(audit).not.toContain(TOKEN);
  });
  it("refuses a broken, a scope-less, an invalid token and a token without cabinets, in Russian, never echoing the token", async () => {
    await useMeta();
    await expect(C.connectMetaAds({ token: "short", actor: ACTOR })).rejects.toThrow(/не похоже на токен/);
    await useMeta({ debug: debugOk({ scopes: ["email"] }) });
    const e1 = (await C.connectMetaAds({ token: TOKEN, actor: ACTOR }).catch((e) => e)) as Error;
    expect(e1.message).toMatch(/нет права ads_read/); expect(e1.message).not.toContain(TOKEN);
    await useMeta({ debug: debugOk({ is_valid: false }) });
    await expect(C.connectMetaAds({ token: TOKEN, actor: ACTOR })).rejects.toThrow(/недействителен/);
    await useMeta({ debug: { error: { message: "Invalid OAuth access token", code: 190 } } });
    await expect(C.connectMetaAds({ token: TOKEN, actor: ACTOR })).rejects.toThrow(/недействителен/);
    await useMeta({ accounts: { data: [] } });
    await expect(C.connectMetaAds({ token: TOKEN, actor: ACTOR })).rejects.toThrow(/не видит ни одного рекламного кабинета/);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from integration_credentials`))[0].n).toBe(0);
  });
  it("a new token revokes the old one (one active), and the cabinets keep their binding", async () => {
    await useMeta(); await C.connectMetaAds({ token: TOKEN, actor: ACTOR });
    await dbm.db().execute(sql`update ad_accounts set default_business = 'polar' where external_id = 'act_111'`);
    await C.connectMetaAds({ token: TOKEN.replace("SECRETTAIL", "NEWTOKENXX"), actor: ACTOR });
    const st = await rows<{ status: string; secret_hint: string }>(sql`select status, secret_hint from integration_credentials order by created_at`);
    expect(st.map((s) => s.status)).toEqual(["revoked", "active"]);
    expect((await rows<{ default_business: string }>(sql`select default_business from ad_accounts where external_id = 'act_111'`))[0].default_business).toBe("polar");
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ad_binding_rules`))[0].n).toBe(2);
  });
  it("tokenWarnings and healthOf: expiry inside six days warns, no ads_management warns, 'never' is fine", () => {
    const now = new Date("2026-11-10T00:00:00Z");
    expect(C.healthOf({ valid: true, expiresAt: null }, now)).toBe("ok");
    expect(C.healthOf({ valid: true, expiresAt: new Date("2026-11-14T00:00:00Z") }, now)).toBe("expiring");
    expect(C.healthOf({ valid: false, expiresAt: null }, now)).toBe("broken");
    expect(C.tokenWarnings({ scopes: ["ads_read"], expiresAt: null }, now).join(" ")).toMatch(/ads_management|только чтение|управлени/i);
  });
});

describe("health: expiring and 190 notify the owner exactly once", () => {
  const notes = async () => (await rows<{ title: string }>(sql`select title from notifications`)).map((n) => n.title);
  it("a token expiring in 3 days: one warning however many times it is checked", async () => {
    await useMeta(); const r = await C.connectMetaAds({ token: TOKEN, actor: ACTOR });
    const now = new Date("2026-11-18T10:00:00Z");
    await useMeta({ debug: debugOk({ expires_at: Math.floor(now.getTime() / 1000) + 3 * 86_400 }) });
    expect((await C.checkMetaCredential(r.credential.id, { now })).health).toBe("expiring");
    await C.checkMetaCredential(r.credential.id, { now }); await C.checkMetaCredential(r.credential.id, { now });
    expect((await notes()).filter((t) => /сбой подключения/.test(t))).toHaveLength(1);
  });
  it("error 190 marks the credential broken and tells the owner once", async () => {
    await useMeta(); const r = await C.connectMetaAds({ token: TOKEN, actor: ACTOR });
    await useMeta({ debug: { error: { message: "Error validating access token", code: 190 } } });
    expect((await C.checkMetaCredential(r.credential.id)).health).toBe("broken");
    await C.markCredentialBroken(r.credential.id);
    expect((await notes()).filter((t) => /сбой подключения/.test(t))).toHaveLength(1);
    expect((await rows<{ status: string }>(sql`select status from integration_credentials`))[0].status).toBe("broken");
  });
  it("a cabinet assigned later appears on «Проверить доступ»; existing bindings stay", async () => {
    await useMeta(); const r = await C.connectMetaAds({ token: TOKEN, actor: ACTOR });
    await dbm.db().execute(sql`update ad_accounts set default_business = 'homestory' where external_id = 'act_111'`);
    await useMeta({ accounts: { data: [...ACCOUNTS.data, { id: "act_333", account_id: "333", name: "Polar new", currency: "EUR", timezone_name: "Europe/Riga", account_status: 1, business: { id: "b1", name: "Glebs Portfolio" } }] } });
    expect((await C.checkMetaCredential(r.credential.id)).health).toBe("ok");
    const accs = await rows<{ external_id: string; default_business: string | null }>(sql`select external_id, default_business from ad_accounts order by external_id`);
    expect(accs).toEqual([{ external_id: "act_111", default_business: "homestory" }, { external_id: "act_222", default_business: null }, { external_id: "act_333", default_business: null }]);
  });
  it("disconnect deletes the ciphertext", async () => {
    await useMeta(); await C.connectMetaAds({ token: TOKEN, actor: ACTOR });
    expect(await A.disconnectMeta(ACTOR)).toBe(1);
    const [c] = await rows<{ status: string; secret_cipher: string | null }>(sql`select status, secret_cipher from integration_credentials`);
    expect(c.status).toBe("revoked"); expect(c.secret_cipher ?? "").toBe("");
  });
});

describe("the API: owner only, token never in the answer", () => {
  const post = async (role: "owner" | "manager" | "viewer", body: unknown) => {
    vi.spyOn(auth, "requireSession").mockResolvedValue(sess(role, ["polar"], role === "owner" ? "owner" : "manager", role === "owner" ? OWNER_ID : "00000000-0000-4000-8000-0000000000b1"));
    const m = await import("@/app/api/integrations/meta-ads/route");
    return m.POST(new Request("https://polar.example.com/api/integrations/meta-ads", { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
  };
  it("a manager and a viewer get 403 on connect and on the overview", async () => {
    await useMeta();
    for (const role of ["manager", "viewer"] as const) {
      const r = await post(role, { action: "connect", token: TOKEN });
      expect(r.status).toBe(403); expect(await r.text()).not.toContain(TOKEN);
    }
    vi.spyOn(auth, "requireSession").mockResolvedValue(sess("manager", ["polar"], "manager"));
    const g = await (await import("@/app/api/integrations/meta-ads/route")).GET();
    expect(g.status).toBe(403);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from integration_credentials`))[0].n).toBe(0);
  });
  it("the owner connects; the answer and the later overview carry the hint, not the token; a bad token is a 4xx in Russian", async () => {
    await useMeta();
    const ok = await post("owner", { action: "connect", token: TOKEN });
    expect(ok.status).toBe(201);
    const t = await ok.text(); expect(t).not.toContain(TOKEN); expect(t).toContain("…TAIL");
    vi.spyOn(auth, "requireSession").mockResolvedValue(sess("owner"));
    const g = await (await import("@/app/api/integrations/meta-ads/route")).GET();
    const gt = await g.text(); expect(g.status).toBe(200); expect(gt).not.toContain(TOKEN); expect(gt).not.toMatch(/secret_?cipher/i);
    await useMeta({ debug: debugOk({ scopes: [] }) });
    const bad = await post("owner", { action: "connect", token: TOKEN.replace("SECRETTAIL", "OTHERTAILX") });
    expect(bad.status).toBeGreaterThanOrEqual(400); expect(bad.status).toBeLessThan(500);
    expect(await bad.text()).toMatch(/нет права/);
  });
  it("the logs of a failed Meta call never contain the token", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined); const spyW = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await useMeta({ fail: () => ({ body: { error: { message: `Invalid token ${TOKEN}`, code: 190 } }, status: 400 }) });
    await C.connectMetaAds({ token: TOKEN, actor: ACTOR }).catch(() => undefined);
    expect(JSON.stringify([...spy.mock.calls, ...spyW.mock.calls])).not.toContain(TOKEN);
    void ACCOUNTS;
  });
});

describe("migration m1_meta_pool (Meta part) stays isolated", () => {
  it("creates its own tables, adds one column to ads_activity and rebuilds ads_daily_v (the only DROP)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const f = readdirSync("./drizzle").find((n) => /_m1_meta_pool\.sql$/.test(n))!;
    expect(f).toBeTruthy();
    const body = readFileSync(`./drizzle/${f}`, "utf8");
    const creates = [...body.matchAll(/^CREATE TABLE "(\w+)"/gm)].map((m) => m[1]).filter((t) => !t.startsWith("material_")).sort();
    expect(creates).toEqual(["ad_accounts", "ad_binding_rules", "ads_api_usage", "ads_breakdowns_daily", "ads_objects", "ads_stats_daily", "fx_daily"]);
    expect([...body.matchAll(/^DROP (\w+) "public"\."(\w+)"/gm)].map((m) => `${m[1]} ${m[2]}`)).toEqual(["VIEW ads_daily_v"]);
    const poolTables = new Set(["material_items", "telegram_sessions"]);
    expect([...body.matchAll(/^ALTER TABLE "(\w+)"/gm)].map((m) => m[1]).filter((t) => !poolTables.has(t))).toEqual(["ads_activity"]);
  });
});
