/**
 * SEO «по запросам и топам» (port of Social Assist): the service-account key from a FILE path, Search Console client / sync / read.
 * All HTTP is fake (`setIntegrationFetch`); the key is generated in the fixture, no real key file exists anywhere.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, saJson, SA_EMAIL, ACCESS_TOKEN, PRIVATE_KEY } from "./fixtures/google/fake";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { gscSync: "gsc-sync" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db"), sa: typeof import("@/lib/search/google-sa"), plan: typeof import("@/lib/search/gsc-plan"), sync: typeof import("@/lib/search/gsc-sync"), read: typeof import("@/lib/search/gsc-read"), http: typeof import("@/lib/integrations/http"), envm: typeof import("@/lib/env"), auth: typeof import("@/lib/integrations/google/auth");
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => (await dbm.db().execute(q)) as unknown as T[];

type Gsc = { sites?: { siteUrl: string; permissionLevel: string }[]; query?: (property: string, body: Record<string, unknown>) => { status?: number; body: unknown } };
let gscCalls: { path: string; body: unknown; auth: string | null }[] = [];
function useNet(g: Gsc = {}) {
  const google = fakeGoogle();
  const f = async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    if (url.host === "www.googleapis.com" && url.pathname.startsWith("/webmasters/v3")) {
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
      gscCalls.push({ path: url.pathname, body, auth: new Headers(init?.headers).get("authorization") });
      const j = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
      if (url.pathname === "/webmasters/v3/sites") return j({ siteEntry: g.sites ?? [{ siteUrl: "sc-domain:homestory.lv", permissionLevel: "siteRestrictedUser" }, { siteUrl: "https://polar.example.lv/", permissionLevel: "siteRestrictedUser" }, { siteUrl: "https://other.lv/", permissionLevel: "siteUnverifiedUser" }] });
      const m = /\/sites\/(.+)\/searchAnalytics\/query$/.exec(url.pathname);
      if (m) { const a = g.query?.(decodeURIComponent(m[1]), body) ?? { body: { rows: [] } }; return j(a.body, a.status ?? 200); }
      return j({ error: { code: 404 } }, 404);
    }
    return google.fetch(input as string, init);
  };
  http.setIntegrationFetch(f as typeof fetch);
}
const setSa = (on: boolean, text = saJson()) => {
  if (on) process.env.GOOGLE_SERVICE_ACCOUNT_FILE = "/run/secrets/gp/google-sa.json"; else delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE;
  envm.resetEnvCache();
  sa.setSaKeyReader(async (p) => { if (p !== "/run/secrets/gp/google-sa.json") throw new Error("ENOENT"); return text; });
};

beforeAll(async () => {
  dbm = await import("@/lib/db"); sa = await import("@/lib/search/google-sa"); plan = await import("@/lib/search/gsc-plan"); sync = await import("@/lib/search/gsc-sync");
  read = await import("@/lib/search/gsc-read"); http = await import("@/lib/integrations/http"); envm = await import("@/lib/env"); auth = await import("@/lib/integrations/google/auth");
});
afterAll(async () => { delete process.env.GOOGLE_SERVICE_ACCOUNT_FILE; envm.resetEnvCache(); await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); gscCalls = []; auth.clearTokenCache(); setSa(true); });
afterEach(() => { http.setIntegrationFetch(null); sa.setSaKeyReader(null); });

describe("pure plan helpers", () => {
  it("backfill windows go newest → oldest, 7 days each, clipped at the horizon", () => {
    const w = plan.backfillWindows("2026-12-01", "2026-11-10");
    expect(w[0]).toEqual({ startDate: "2026-11-24", endDate: "2026-11-30" });
    expect(w.at(-1)!.startDate).toBe("2026-11-10");
    expect(plan.horizonDay("2026-12-02")).toBe("2025-08-02");
  });
  it("query rows: repeated key after clipping is summed (weighted position), bad days dropped", () => {
    const r = plan.parseQueryRows([{ keys: ["2026-11-01", "aizkari", "https://homestory.lv/a"], clicks: 1, impressions: 10, ctr: 0.1, position: 4 }, { keys: ["2026-11-01", "aizkari", "https://homestory.lv/a"], clicks: 1, impressions: 30, ctr: 0, position: 8 }, { keys: ["x", "a", "b"], clicks: 1, impressions: 1, ctr: 1, position: 1 }]);
    expect(r).toHaveLength(1); expect(r[0].impressions).toBe(40); expect(r[0].position).toBe(7); expect(r[0].rowKey).toMatch(/^[0-9a-f]{32}$/);
  });
  it("properties matching the brand site come first (domain property before URL prefix)", () => {
    expect(plan.suggestProperties([{ siteUrl: "https://www.homestory.lv/" }, { siteUrl: "sc-domain:homestory.lv" }, { siteUrl: "https://x.lv/" }], "https://homestory.lv/ru/")).toEqual(["sc-domain:homestory.lv", "https://www.homestory.lv/"]);
  });
});

describe("service account key uploaded in the panel (encrypted in integration_credentials)", () => {
  const upload = async (text = saJson()) => {
    const creds = await import("@/lib/integrations/credentials");
    const pub = sa.inspectSaKey(text);
    await creds.saveCredential({ provider: "google_sa", authMode: "service_account", secret: text, status: "active", meta: { email: pub.email, projectId: pub.projectId }, actor: { kind: "system" } });
    sa.resetSaCache();
  };
  it("without a file path the uploaded key works; the row holds ciphertext only", async () => {
    setSa(false);
    expect(await sa.saConfigured()).toBe(false);
    await upload();
    expect(await sa.saConfigured()).toBe(true);
    expect(await sa.serviceAccountState()).toMatchObject({ configured: true, ok: true, email: SA_EMAIL });
    const [r] = await rows<{ secret_cipher: string }>(sql`select secret_cipher from integration_credentials where provider = 'google_sa'`);
    expect(r.secret_cipher).not.toContain("PRIVATE KEY");
  });
  it("the uploaded key wins over a broken file path; revoking it falls back to the file", async () => {
    setSa(true, "not json");
    expect((await sa.serviceAccountState()).error).toBe("KEY_INVALID");
    await upload();
    expect((await sa.serviceAccountState()).ok).toBe(true);
    const creds = await import("@/lib/integrations/credentials");
    const [r] = await rows<{ id: string }>(sql`select id from integration_credentials where provider = 'google_sa'`);
    await creds.revokeCredential(r.id, { kind: "system" }); sa.resetSaCache();
    expect((await sa.serviceAccountState()).error).toBe("KEY_INVALID");
  });
  it("inspectSaKey refuses anything that is not a service-account JSON", () => {
    expect(() => sa.inspectSaKey("not json")).toThrow();
    expect(() => sa.inspectSaKey(JSON.stringify({ type: "authorized_user", client_id: "x", client_secret: "y", refresh_token: "z" }))).toThrow();
    expect(sa.inspectSaKey(saJson()).email).toBe(SA_EMAIL);
  });
});

describe("service account key from a file path", () => {
  it("not configured without the path; never reads a file then", async () => {
    setSa(false);
    expect(await sa.serviceAccountState()).toMatchObject({ configured: false, ok: false, error: "NOT_CONFIGURED" });
    expect(await sa.serviceAccountEmail()).toBeNull();
  });
  it("a readable key gives the public e-mail; the state never carries the key", async () => {
    const st = await sa.serviceAccountState();
    expect(st).toMatchObject({ configured: true, ok: true, email: SA_EMAIL });
    expect(JSON.stringify(st)).not.toContain("PRIVATE KEY");
  });
  it("junk in the file → KEY_INVALID; missing file → KEY_UNREADABLE", async () => {
    setSa(true, "not json");
    expect((await sa.serviceAccountState()).error).toBe("KEY_INVALID");
    sa.setSaKeyReader(async () => { throw new Error("ENOENT"); });
    expect((await sa.serviceAccountState()).error).toBe("KEY_UNREADABLE");
  });
  it("token for the Search Console scope: a signed JWT goes to the token endpoint, the key is never in a call", async () => {
    const calls: string[] = [];
    http.setIntegrationFetch((async (u: string, init?: RequestInit) => { calls.push(String(init?.body ?? "")); return new Response(JSON.stringify({ access_token: ACCESS_TOKEN, expires_in: 3600 }), { status: 200 }); }) as unknown as typeof fetch);
    expect(await sa.saToken(sa.GSC_SCOPE)).toBe(ACCESS_TOKEN);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("grant_type=urn");
    expect(calls[0]).not.toContain(PRIVATE_KEY.slice(40, 80));
  });
});

describe("connect a site to ONE brand", () => {
  it("discover: only verified sites, the brand's own domain marked; nothing is connected by itself", async () => {
    useNet();
    await (await import("@/lib/posts")).getBrand("homestory");
    await dbm.db().execute(sql`update brand set website_url = 'https://homestory.lv/ru/' where id = 2`);
    const d = await sync.discoverSites("homestory");
    expect(d.error).toBeNull();
    expect(d.sites.map((s) => s.siteUrl)).toEqual(["sc-domain:homestory.lv", "https://polar.example.lv/"]);
    expect(d.sites[0].suggested).toBe(true);
    expect(await rows(sql`select 1 from gsc_sites`)).toHaveLength(0);
  });
  it("a site of another brand is refused (brands never mix); an invisible site is refused", async () => {
    useNet();
    await sync.connectSite("homestory", "sc-domain:homestory.lv", null);
    await expect(sync.connectSite("polar", "sc-domain:homestory.lv", null)).rejects.toThrow(/другому предприятию/);
    await expect(sync.connectSite("polar", "https://nope.lv/", null)).rejects.toThrow(/не видит/);
  });
  it("without the key: discovery says NOT_CONFIGURED and makes no call", async () => {
    setSa(false); useNet();
    expect(await sync.discoverSites("homestory")).toMatchObject({ configured: false, error: "NOT_CONFIGURED" });
    expect(gscCalls).toHaveLength(0);
  });
});

const NOW = new Date("2026-12-02T06:00:00Z");
function answer(dayRows: (date: string) => { query: string; page: string; clicks: number; impressions: number; position: number }[]) {
  return (_p: string, body: Record<string, unknown>) => {
    const dims = body.dimensions as string[], start = String(body.startDate), end = String(body.endDate);
    if (Number(body.startRow) > 0) return { body: { rows: [] } };
    const days: string[] = []; for (let d = start; d <= end; d = plan.addDays(d, 1)) days.push(d);
    const out = days.flatMap((d) => {
      const rs = dayRows(d);
      if (dims.length === 1) return rs.length ? [{ keys: [d], clicks: rs.reduce((a, r) => a + r.clicks, 0), impressions: rs.reduce((a, r) => a + r.impressions, 0) + 5, ctr: 0, position: 5 }] : [];
      if (dims.length === 2) return rs.map((r) => ({ keys: [d, r.page], clicks: r.clicks, impressions: r.impressions, ctr: 0, position: r.position }));
      return rs.map((r) => ({ keys: [d, r.query, r.page], clicks: r.clicks, impressions: r.impressions, ctr: 0, position: r.position }));
    });
    return { body: { rows: out } };
  };
}
const fixedDeps = (budgetMs = 60_000) => {
  let t = NOW.getTime();
  return { query: async (p: string, x: import("@/lib/search/gsc-client").GscQuery) => (await import("@/lib/search/gsc-client")).queryGsc(p, x, { sleep: async () => undefined }), now: () => new Date((t += 1_000)), sleep: async () => undefined, budgetMs, pauseMs: 0 };
};

describe("sync and «Позиции»", () => {
  it("first run: recent window + backfill under the budget, rows stored per brand, then read back", async () => {
    useNet({ query: answer((d) => d >= "2026-10-01" ? [{ query: "aizkari rīgā", page: "https://homestory.lv/aizkari", clicks: 2, impressions: 100, position: 6 }, { query: "homestory", page: "https://homestory.lv/", clicks: 10, impressions: 20, position: 1 }] : []) });
    const site = await sync.connectSite("homestory", "sc-domain:homestory.lv", null);
    const r = await sync.syncSite(site.id, fixedDeps());
    expect(r.ok).toBe(true);
    expect(r.windows).toBeGreaterThan(5);
    expect(gscCalls.every((c) => c.auth === `Bearer ${ACCESS_TOKEN}`)).toBe(true);
    const [s] = await rows<{ business: string; n: number }>(sql`select business::text, count(*)::int as n from gsc_query_daily group by business`);
    expect(s.business).toBe("homestory");
    const [st] = await rows<{ status: string; last_data_date: string }>(sql`select status, last_data_date::text from gsc_sites`);
    expect(st.status).toBe("active"); expect(st.last_data_date).toBe("2026-12-02");

    const p = (await read.periodsFor(site, 28))!;
    expect(p.current.to).toBe("2026-12-02");
    const ov = await read.readOverview(site, p);
    expect(ov.now.clicks).toBe(28 * 12);
    expect(ov.hidden!.impressions).toBeGreaterThan(0);
    const t = await read.readQueryTable(site, p, read.brandTerms("homestory"), { sort: "impressions", dir: "desc", search: "", bucket: "all", branded: "non", offset: 0, days: 28 });
    expect(t.rows.map((x) => x.query)).toEqual(["aizkari rīgā"]);
    expect(t.rows[0].position).toBeCloseTo(6);
    const opps = await read.readOpportunities(site, p, read.brandTerms("homestory"));
    expect(opps.some((o) => o.type === "striking" && o.query === "aizkari rīgā")).toBe(true);
    // another brand never sees these rows
    expect((await read.positionsFor("polar", ["aizkari rīgā"])).size).toBe(0);
    expect((await read.positionsFor("homestory", ["aizkari rīgā"])).get("aizkari rīgā")?.position).toBeCloseTo(6);
  });
  it("a budget of 0 stops the backfill after the recent window; the next run continues from there", async () => {
    useNet({ query: answer(() => [{ query: "aizkari", page: "https://homestory.lv/", clicks: 1, impressions: 10, position: 3 }]) });
    const site = await sync.connectSite("homestory", "sc-domain:homestory.lv", null);
    const r = await sync.syncSite(site.id, { ...fixedDeps(), budgetMs: 0 });
    expect(r).toMatchObject({ ok: true, windows: 1, backfillDone: false });
    const [a] = await rows<{ f: string | null }>(sql`select backfilled_from::text as f from gsc_sites`);
    expect(a.f).toBe("2026-11-25");
  });
  it("no access → the site is marked «error» with the code; the daily job skips it within the hour", async () => {
    useNet({ query: () => ({ status: 403, body: { error: { code: 403, errors: [{ reason: "forbidden" }] } } }) });
    const site = await sync.connectSite("homestory", "sc-domain:homestory.lv", null);
    const r = await sync.syncSite(site.id, fixedDeps());
    expect(r).toMatchObject({ ok: false, error: "NO_ACCESS" });
    const [st] = await rows<{ status: string; error_code: string }>(sql`select status, error_code from gsc_sites`);
    expect(st).toEqual({ status: "error", error_code: "NO_ACCESS" });
    expect((await sync.runDueSyncs({ now: new Date() })).results).toHaveLength(0);
  });
  it("the daily job does nothing without the key file", async () => {
    setSa(false);
    expect(await sync.runDueSyncs()).toEqual({ skipped: "NOT_CONFIGURED", results: [] });
  });
});
