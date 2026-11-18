/** M2-3/M2-4 (M2 review): the Google screens — empty states, business scope on the server, SMM without money, PMax without groups. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { fakeGoogle, saJson, CUSTOMER, CAMP_SEARCH, CAMP_PMAX, N_SEARCH, N_PMAX } from "./fixtures/google/fake";
import { seedUsers } from "./helpers/seed";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncGoogle: "ads-sync-google", kwPlannerMonthly: "kw" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/ads/google", useSearchParams: () => new URLSearchParams(), redirect: (u: string) => { throw new Error(`redirect ${u}`); } }));

let dbm: typeof import("@/lib/db"), S: typeof import("@/lib/ads/sync/google"), http: typeof import("@/lib/integrations/http"), C: typeof import("@/lib/integrations/google/connect"), auth: typeof import("@/lib/integrations/google/auth");
let V: typeof import("@/lib/ads/google-view"), KV: typeof import("@/lib/kw/view"), scope: typeof import("@/lib/marketing/scope"), store: typeof import("@/lib/kw/store");
let tree: typeof import("@/components/ads/google/tree"), lists: typeof import("@/components/ads/google/lists"), seg: typeof import("@/components/ads/google/segments"), parts: typeof import("@/components/ads/google/parts"), kw: typeof import("@/components/ads/google/kw-view");
let u: Awaited<ReturnType<typeof seedUsers>>;
const NOW = new Date("2026-11-18T09:00:00Z"), TODAY = "2026-11-18";
const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(el);
type Sess = typeof u.owner;
const ms = (s: Sess, p?: string) => scope.resolveMarketingScope(s, p);

beforeAll(async () => {
  dbm = await import("@/lib/db"); S = await import("@/lib/ads/sync/google"); http = await import("@/lib/integrations/http"); C = await import("@/lib/integrations/google/connect"); auth = await import("@/lib/integrations/google/auth");
  V = await import("@/lib/ads/google-view"); KV = await import("@/lib/kw/view"); scope = await import("@/lib/marketing/scope"); store = await import("@/lib/kw/store");
  tree = await import("@/components/ads/google/tree"); lists = await import("@/components/ads/google/lists"); seg = await import("@/components/ads/google/segments"); parts = await import("@/components/ads/google/parts"); kw = await import("@/components/ads/google/kw-view");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); auth.clearTokenCache(); u = await seedUsers(); });
afterEach(() => { http.setIntegrationFetch(null); });

async function synced() {
  http.setIntegrationFetch(fakeGoogle().fetch);
  await C.connectGoogleAds({ secretText: saJson(), actor: { kind: "user", id: u.owner.userId }, now: NOW });
  await dbm.db().execute(sql`update ad_accounts set sync_enabled = true where platform = 'google'`);
  for (const j of S.GOOGLE_SYNC_JOBS) await S.runGoogleSync(j, CUSTOMER, { now: NOW, sleep: async () => undefined, force: true, noAi: true });
}

describe("empty states (nothing connected, nothing synced)", () => {
  it("each view says what is missing and what to do; no zero tables pretending to be data", async () => {
    const data = await V.loadGoogleScreen(u.owner, ms(u.owner), { p: "14d" }, TODAY);
    expect(data.tree).toEqual([]); expect(data.connection.state).toBe("none");
    expect(html(createElement(tree.GoogleTree, { tree: data.tree, money: true, unassigned: 0, isOwner: true }))).toContain("кампаний с показами нет");
    expect(html(createElement(lists.GoogleNegatives, { d: await V.loadNegatives(u.owner, ms(u.owner)) }))).toContain("Минус-слов в кабинете пока нет");
    expect(html(createElement(lists.GoogleRecs, { rows: await V.loadRecommendations(u.owner, ms(u.owner)) }))).toContain("Рекомендаций Google нет");
    expect(html(createElement(seg.GoogleSegments, { s: await V.loadSegments(u.owner, ms(u.owner), { p: "14d" }, TODAY), money: true }))).toContain("Данных по часам пока нет");
    expect((await V.loadSearchTerms(u.owner, ms(u.owner), {}, TODAY)).total).toBe(0);
    expect(await V.loadGoogleJournal(u.owner, ms(u.owner))).toEqual([]);
  });
  it("the connection strip: the owner gets the «Подключить» link, a manager is told the owner connects it", async () => {
    const owner = html(createElement(parts.GoogleConnectionStrip, { c: await V.loadGoogleConnection({ biz: ["polar", "homestory"], unassigned: true }, true), isOwner: true, now: NOW }));
    expect(owner).toContain('href="/marketing/connections"');
    const mgr = html(createElement(parts.GoogleConnectionStrip, { c: await V.loadGoogleConnection({ biz: ["polar"], unassigned: false }, false), isOwner: false, now: NOW }));
    expect(mgr).toContain("Подключает владелец"); expect(mgr).not.toContain('href="/marketing/connections"');
  });
  it("keywords before the core is loaded: the manager gets the load button text, the core screen is not empty-looking", async () => {
    const [b] = await KV.loadKeywordsScreen(u.mgrPolar, ms(u.mgrPolar), {}, TODAY);
    expect(b.loaded).toBe(false); expect(b.plannerReady).toBe(false);
    const h = html(createElement(kw.KeywordsBusiness, { b, q: {}, money: true, canManage: true, canIdea: true }));
    expect(h).toContain("Ядро не загружено"); expect(h).toContain("Keyword Planner недоступен до подключения Google Ads");
  });
});

describe("scope on the server", () => {
  it("a Polar manager reads only Polar campaigns, terms, negatives, recommendations and journal; HomeStory's manager only PMax", async () => {
    await synced();
    const p = await V.loadGoogleScreen(u.mgrPolar, ms(u.mgrPolar), { p: "14d" }, TODAY);
    expect(p.tree.map((n) => n.id)).toEqual([CAMP_SEARCH]); expect(p.unassignedCampaigns).toBe(0);
    const h = await V.loadGoogleScreen(u.mgrHs, ms(u.mgrHs), { p: "14d" }, TODAY);
    expect(h.tree.map((n) => n.id)).toEqual([CAMP_PMAX]);
    expect(JSON.stringify(h)).not.toContain(N_SEARCH);
    expect((await V.loadSearchTerms(u.mgrHs, ms(u.mgrHs), {}, TODAY)).rows.map((r) => r.term)).toEqual(["kardiff pmax term"]);
    expect((await V.loadSearchTerms(u.mgrPolar, ms(u.mgrPolar), {}, TODAY)).rows.map((r) => r.term).sort()).toEqual(["ledus vanna pirkt", "ledus vanna rīga"]);
    expect((await V.loadNegatives(u.mgrHs, ms(u.mgrHs))).negatives).toEqual([]);
    expect((await V.loadNegatives(u.mgrPolar, ms(u.mgrPolar))).negatives.map((n) => n.text)).toEqual(["bezmaksas"]);
    expect(await V.loadRecommendations(u.mgrHs, ms(u.mgrHs))).toEqual([]);
    expect((await V.loadRecommendations(u.mgrPolar, ms(u.mgrPolar))).length).toBe(2);
    expect(await V.loadGoogleJournal(u.mgrHs, ms(u.mgrHs))).toEqual([]);
    // the manager asking for «all» or for the other business still gets his own
    expect((await V.loadGoogleScreen(u.mgrPolar, ms(u.mgrPolar, "homestory"), { p: "14d" }, TODAY)).tree.map((n) => n.id)).toEqual([CAMP_SEARCH]);
  });
  it("the owner's «Оба» shows both; errors of the cabinet only to the owner", async () => {
    await synced();
    await dbm.db().execute(sql`update ad_accounts set last_error = 'Google: тест ошибки' where platform = 'google'`);
    const o = await V.loadGoogleScreen(u.owner, ms(u.owner, "all"), { p: "14d" }, TODAY);
    expect(o.tree.map((n) => n.id).sort()).toEqual([CAMP_SEARCH, CAMP_PMAX]);
    expect(o.connection.accounts[0].lastError).toBe("Google: тест ошибки");
    const m = await V.loadGoogleConnection({ biz: ["polar"], unassigned: false }, false);
    expect(m.accounts.every((a) => a.lastError === null)).toBe(true);
  });
  it("PMax has asset groups and no ad groups / keywords in the tree; the render says so", async () => {
    await synced();
    const o = await V.loadGoogleScreen(u.owner, ms(u.owner, "all"), { p: "14d" }, TODAY);
    const pmax = o.tree.find((n) => n.id === CAMP_PMAX)!;
    expect(pmax.children.map((c) => c.level)).toEqual(["asset_group"]);
    const search = o.tree.find((n) => n.id === CAMP_SEARCH)!;
    expect(search.children.map((c) => c.level)).toEqual(["ad_group"]);
    const h = html(createElement(tree.GoogleTree, { tree: o.tree, money: true, unassigned: o.unassignedCampaigns, isOwner: true }));
    expect(h).toContain(N_PMAX); expect(h).toContain("групп объявлений и ключей у неё нет");
  });
});

describe("SMM sees no money", () => {
  it("the Google cabinet is closed to SMM (no ads.read); the keyword screen opens without any euro, bid or spend", async () => {
    expect(V.accessOf(u.smm)).toMatchObject({ full: false, money: false });
    await synced();
    await store.loadStarterCore(null, "polar");
    await store.addKeywords("polar", [{ lang: "lv", text: "ledus vanna rīga" }], "manual");
    const [kid] = (await dbm.db().execute(sql`select id from kw_keywords where normalized = 'ledus vanna rīga'`)) as unknown as { id: string }[];
    await dbm.db().insert(dbm.schema.kwMetricsMonthly).values({ keywordId: kid.id, month: "2026-11-01", lang: "lv", avgMonthlySearches: 50, rangeLow: 20, rangeHigh: 90, bidLowMicros: 310000, bidHighMicros: 1250000 });
    const access = V.accessOf(u.smm);
    const [b] = await KV.loadKeywordsScreen(u.smm, ms(u.smm), {}, TODAY);
    expect(b.business).toBe("polar");
    const h = html(createElement(kw.KeywordsBusiness, { b, q: {}, money: access.money, canManage: false, canIdea: true }));
    expect(h).toMatch(/ledus vanna rīga/i); expect(h).toContain("20–90");
    expect(h).not.toMatch(/€|ставка верха страницы/);
    const acc = html(createElement(kw.AccountKeywords, { rows: await KV.loadAccountKeywords(u.smm, ms(u.smm), TODAY), money: access.money }));
    expect(acc).toContain("ledus vanna rīga"); expect(acc).not.toMatch(/€/);
    // the owner sees money on the same screen
    const [ob] = (await KV.loadKeywordsScreen(u.owner, ms(u.owner, "polar"), {}, TODAY));
    expect(html(createElement(kw.KeywordsBusiness, { b: ob, q: {}, money: true, canManage: true, canIdea: true }))).toMatch(/ставка верха страницы/);
  });
  it("the starter lists are shown as «предложено», Polar's medical list included, with the note that nothing is sent to Google", async () => {
    await store.loadStarterCore(null, "polar");
    const [b] = await KV.loadKeywordsScreen(u.owner, ms(u.owner, "polar"), {}, TODAY);
    const med = b.lists.find((l) => l.kind === "medical")!;
    expect(med.status).toBe("proposed");
    const h = html(createElement(kw.KeywordsBusiness, { b, q: {}, money: true, canManage: false, canIdea: false }));
    expect(h).toContain("Polar · медицинские запросы"); expect(h).toContain("Панель ничего не отправляет в Google Ads");
  });
});
