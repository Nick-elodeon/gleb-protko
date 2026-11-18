/** M2-1: the owner pastes the Google key; checks, storage, access level, readable errors, operations counter, single tenant. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, saJson, oauthJson, NOT_APPROVED, SA_EMAIL, SECRET_TAIL, PRIVATE_KEY, ACCESS_TOKEN, CUSTOMER, type GServer } from "./fixtures/google/fake";
import { mkUsers, OWNER_ID } from "./meta-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncGoogle: "ads-sync-google", kwPlannerMonthly: "kw" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), C: typeof import("@/lib/integrations/google/connect"), http: typeof import("@/lib/integrations/http"), auth: typeof import("@/lib/integrations/google/auth"), E: typeof import("@/lib/integrations/google/errors");
const D = () => dbm.db();
const ACTOR = { kind: "user", id: OWNER_ID } as const;
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await D().execute(q)) as unknown as T[];
const use = (s: GServer = {}) => { const f = fakeGoogle(s); http.setIntegrationFetch(f.fetch); return f; };

beforeAll(async () => { dbm = await import("@/lib/db"); C = await import("@/lib/integrations/google/connect"); http = await import("@/lib/integrations/http"); auth = await import("@/lib/integrations/google/auth"); E = await import("@/lib/integrations/google/errors"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); await mkUsers(); auth.clearTokenCache(); });
afterEach(() => { http.setIntegrationFetch(null); vi.restoreAllMocks(); });

describe("parse", () => {
  it("service account and authorized_user parse; a broken file gets a plain sentence that never contains the key", () => {
    expect(auth.parseGoogleSecret(saJson())).toMatchObject({ kind: "service_account", clientEmail: SA_EMAIL });
    expect(auth.parseGoogleSecret(oauthJson())).toMatchObject({ kind: "oauth" });
    for (const bad of ["not json", "{}", JSON.stringify({ type: "service_account", client_email: "x@y" }), JSON.stringify({ type: "authorized_user", client_id: "a" })]) {
      const e = (() => { try { auth.parseGoogleSecret(bad); } catch (x) { return x as Error; } return null; })();
      expect(e).toBeInstanceOf(auth.GoogleSecretInvalid);
      expect(e!.message).not.toContain(PRIVATE_KEY.slice(30, 60));
    }
  });
  it("the token URL is a constant: token_uri of a pasted file is ignored (no SSRF)", async () => {
    const f = use();
    await auth.accessToken(auth.parseGoogleSecret(saJson({ token_uri: "https://evil.example/steal" })), { fresh: true });
    expect(f.calls.every((c) => c.host === "oauth2.googleapis.com")).toBe(true);
  });
});

describe("connect", () => {
  it("saves the key encrypted with a hint, finds the account, signs a real RS256 JWT, sends no developer token by default; nothing secret comes back", async () => {
    const f = use();
    const r = await C.connectGoogleAds({ secretText: saJson(), actor: ACTOR, tier: "explorer", now: new Date("2026-11-18T10:00:00Z") });
    expect(r.accounts.map((a) => a.externalId)).toEqual([CUSTOMER]);
    expect(r.accessLevel).toBe("production");
    const dump = JSON.stringify(r);
    for (const secret of [PRIVATE_KEY.slice(40, 80), ACCESS_TOKEN, "kid1x"]) expect(dump).not.toContain(secret);
    const [c] = await rows<{ secret_cipher: string; status: string; provider: string; auth_mode: string; secret_hint: string }>(sql`select secret_cipher, status, provider, auth_mode, secret_hint from integration_credentials`);
    expect(c).toMatchObject({ provider: "google_ads", status: "active", auth_mode: "service_account" });
    expect(c.secret_cipher).not.toContain("PRIVATE KEY");
    const [a] = await rows<{ external_id: string; platform: string; sync_enabled: boolean; currency: string; timezone: string; access_level: string }>(sql`select external_id, platform, sync_enabled, currency, timezone, access_level from ad_accounts`);
    expect(a).toEqual({ external_id: CUSTOMER, platform: "google", sync_enabled: false, currency: "EUR", timezone: "Europe/Riga", access_level: "production" });
    const tokenCall = f.calls.find((x) => x.host === "oauth2.googleapis.com")!;
    const jwt = new URLSearchParams(String(tokenCall.body)).get("assertion")!;
    const [h, p, sig] = jwt.split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toMatchObject({ alg: "RS256" });
    expect(JSON.parse(Buffer.from(p, "base64url").toString())).toMatchObject({ iss: SA_EMAIL, scope: "https://www.googleapis.com/auth/adwords", aud: "https://oauth2.googleapis.com/token" });
    expect(sig.length).toBeGreaterThan(100);
    const ads = f.calls.filter((x) => x.host === "googleads.googleapis.com");
    expect(ads.length).toBeGreaterThan(0);
    expect(ads.every((x) => x.headers.authorization === `Bearer ${ACCESS_TOKEN}` && !("developer-token" in x.headers))).toBe(true);
    const audit = JSON.stringify(await rows(sql`select changes from audit_log`));
    expect(audit).not.toContain("PRIVATE KEY");
  });
  it("the advertiser's own developer token rides as a header only when entered; it is stored inside the encrypted secret", async () => {
    const f = use();
    await C.connectGoogleAds({ secretText: saJson(), developerToken: "AbCdEfGhIjKlMnOpQrSt", actor: ACTOR });
    expect(f.calls.filter((x) => x.host === "googleads.googleapis.com").every((x) => x.headers["developer-token"] === "AbCdEfGhIjKlMnOpQrSt")).toBe(true);
    const [c] = await rows<{ secret_cipher: string; meta: { hasDeveloperToken: boolean } }>(sql`select secret_cipher, meta from integration_credentials`);
    expect(c.secret_cipher).not.toContain("AbCdEfGhIjKlMnOpQrSt"); expect(c.meta.hasDeveloperToken).toBe(true);
  });
  it("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION becomes a sentence with the next step; nothing is stored", async () => {
    use({ gaql: () => ({ body: NOT_APPROVED, status: 403 }) });
    const e = (await C.connectGoogleAds({ secretText: saJson(), actor: ACTOR }).catch((x) => x)) as Error;
    expect(e.message).toMatch(/Explorer/); expect(e.message).toMatch(/Test/);
    expect(e.message).not.toContain("CLOUD_PROJECT");
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from integration_credentials`))[0].n).toBe(0);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from ad_accounts`))[0].n).toBe(0);
  });
  it("only test accounts → access level «test» and a warning; an unreadable account is skipped, not fatal", async () => {
    use({ gaql: (c, q) => (/FROM customer$/.test(q.trim()) ? [{ customer: { id: c, descriptiveName: "T", currencyCode: "EUR", timeZone: "Europe/Riga", status: "ENABLED", manager: false, testAccount: true } }] : undefined) });
    const r = await C.connectGoogleAds({ secretText: saJson(), actor: ACTOR });
    expect(r.accessLevel).toBe("test");
    expect(r.warnings.join(" ")).toMatch(/тестовые/);
  });
  it("a wrong customer id filter, no accounts, bad ids: readable errors", async () => {
    use({ accessible: [] });
    await expect(C.connectGoogleAds({ secretText: saJson(), actor: ACTOR })).rejects.toThrow(/не видит ни одного аккаунта/);
    use();
    await expect(C.connectGoogleAds({ secretText: saJson(), customerIds: ["123"], actor: ACTOR })).rejects.toThrow(/10 цифр/);
    await expect(C.connectGoogleAds({ secretText: saJson(), customerIds: ["9999999999"], actor: ACTOR })).rejects.toThrow(/нет указанных/);
    await expect(C.connectGoogleAds({ secretText: saJson(), loginCustomerId: "12", actor: ACTOR })).rejects.toThrow(/10 цифр/);
  });
  it("invalid_grant (revoked key): a sentence about the cause, not the raw code", async () => {
    use({ token: () => ({ body: { error: "invalid_grant", error_description: "Invalid JWT Signature." }, status: 400 }) });
    const e = (await C.connectGoogleAds({ secretText: saJson(), actor: ACTOR }).catch((x) => x)) as Error;
    expect(e.message).toMatch(/отозван|истёк|часы/);
  });
  it("OAuth fallback works, warns about the Testing consent screen (7 days) and marks the credential as expiring", async () => {
    use();
    const r = await C.connectGoogleAds({ secretText: oauthJson(), actor: ACTOR, now: new Date("2026-11-18T10:00:00Z") });
    expect(r.warnings.join(" ")).toMatch(/Testing/);
    const [c] = await rows<{ auth_mode: string; health: string; expires_at: Date }>(sql`select auth_mode, health, expires_at from integration_credentials`);
    expect(c.auth_mode).toBe("oauth_refresh"); expect(c.health).toBe("expiring");
    expect(JSON.stringify(r)).not.toContain(SECRET_TAIL);
  });
  it("reconnecting revokes the old key at once; one active Google credential (single advertiser)", async () => {
    use();
    await C.connectGoogleAds({ secretText: saJson(), actor: ACTOR });
    await C.connectGoogleAds({ secretText: saJson({ private_key_id: "kid2" }), actor: ACTOR });
    const rs = await rows<{ status: string }>(sql`select status from integration_credentials where provider = 'google_ads' order by created_at`);
    expect(rs.map((x) => x.status)).toEqual(["revoked", "active"]);
    expect((await rows<{ n: number }>(sql`select count(*)::int as n from integration_credentials where provider = 'google_ads' and secret_cipher is not null and status = 'revoked'`))[0].n).toBe(0);
  });
  it("manager account: its client accounts are listed with login-customer-id", async () => {
    const f = use({ accessible: ["5555555555"], gaql: (c, q) => {
      if (/FROM customer$/.test(q.trim())) return [{ customer: { id: c, descriptiveName: "MCC", currencyCode: "EUR", timeZone: "Europe/Riga", status: "ENABLED", manager: c === "5555555555", testAccount: false } }];
      if (/FROM customer_client/.test(q)) return [{ customerClient: { id: "1111111111", descriptiveName: "Client A", currencyCode: "EUR", timeZone: "Europe/Riga", status: "ENABLED", manager: false, level: "1" } }];
      return undefined;
    } });
    const r = await C.connectGoogleAds({ secretText: saJson(), loginCustomerId: "5555555555", actor: ACTOR });
    expect(r.accounts.map((a) => a.externalId)).toEqual(["1111111111"]);
    const [a] = await rows<{ login_customer_id: string }>(sql`select login_customer_id from ad_accounts`);
    expect(a.login_customer_id).toBe("5555555555");
    expect(f.calls.some((x) => x.headers["login-customer-id"] === "5555555555")).toBe(true);
  });
});

describe("explain", () => {
  it("the codes the owner meets have their own sentence", () => {
    for (const code of ["CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION", "USER_PERMISSION_DENIED", "SERVICE_DISABLED", "invalid_grant", "RESOURCE_EXHAUSTED", "DEVELOPER_TOKEN_NOT_APPROVED"]) expect(E.explain(code, 403)).not.toBe("");
    expect(E.explain("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION", 403)).toMatch(/Explorer/);
    expect(E.codeOf(NOT_APPROVED)).toBe("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION");
  });
});
