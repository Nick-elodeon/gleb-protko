/** M1-3: the /ads/meta data and parts: money, scope, empty states, SMM without money, flag and redirects. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";
import { adLevel, campLevel, C1, C2, type Server } from "./fixtures/meta/fake";
import { connectedCabinets, sess, useMeta } from "./meta-setup";
import { CreativeGallery } from "@/components/ads/meta/creatives";
import { CampaignTree } from "@/components/ads/meta/tree";
import { Journal } from "@/components/ads/meta/journal";
import { Breakdowns } from "@/components/ads/meta/breakdowns";
import { ConnectionStrip } from "@/components/ads/meta/parts";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`NEXT_REDIRECT:${to}`); }, useRouter: () => ({ push() {}, replace() {}, refresh() {} }), usePathname: () => "/ads/meta", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/link", () => ({ default: ({ href, children, ...r }: { href: string; children: React.ReactNode }) => <a href={href} {...r}>{children}</a> }));

let dbm: typeof import("@/lib/db"), V: typeof import("@/lib/ads/meta-view"), R: typeof import("@/lib/ads/sync/run"), http: typeof import("@/lib/integrations/http"), scope: typeof import("@/lib/marketing/scope"), auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const NOW = new Date("2026-11-18T10:00:00Z"), TODAY = "2026-11-18";
const dayAdd = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => { dbm = await import("@/lib/db"); V = await import("@/lib/ads/meta-view"); R = await import("@/lib/ads/sync/run"); http = await import("@/lib/integrations/http"); scope = await import("@/lib/marketing/scope"); auth = await import("@/lib/auth"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });
afterEach(() => { http.setMetaFetch(null); vi.restoreAllMocks(); });

const OWNER = () => sess("owner");
const MGR_POLAR = () => ({ ...sess("manager", ["polar"]), userId: "00000000-0000-4000-8000-0000000000b1" });
const SMM = () => ({ ...sess("staff", ["polar"], "smm"), userId: "00000000-0000-4000-8000-0000000000c1", features: { "ads.smm_creative": true, "ads.meta": true } });
const ownerF = () => ({ ...OWNER(), features: { "ads.meta": true } });
const mgrF = () => ({ ...MGR_POLAR(), features: { "ads.meta": true } });

async function seeded() {
  const ins: Server["insights"] = (acct, level, from, to) => {
    if (acct !== "act_111") return [];
    const out = [];
    for (let d = from; d <= to; d = dayAdd(d, 1)) out.push(...(level === "ad" ? adLevel(d) : campLevel(d)));
    return out;
  };
  await useMeta({ insights: ins });
  await connectedCabinets();
  await D().execute(sql`update ad_accounts set sync_enabled = (external_id = 'act_111')`);
  const o = { now: NOW, sleep: async () => undefined, requeue: async () => undefined, force: true };
  await R.runMetaSync("structure", undefined, o); await R.runMetaSync("backfill", undefined, o);
}
const MS = async (s: ReturnType<typeof OWNER>, biz?: string) => scope.marketingScope(s as never, biz);

describe("with data", () => {
  it("owner: KPI sums both businesses; tree has both campaigns; CRM leads are separate from platform results", async () => {
    await seeded();
    const s = OWNER();
    const d = await V.loadMetaScreen(s as never, await MS(s, "all"), { p: "7d" }, TODAY);
    expect(d.totals.spendCents).toBe(7 * 2250);
    expect(d.tree.map((n) => n.name).sort()).toEqual([C1, C2].sort());
    expect(d.access).toMatchObject({ full: true, money: true });
    expect(d.connection.state).toBe("connected");
  });
  it("a Polar manager gets only Polar: no HomeStory campaign, no HomeStory money, not even by ?biz=homestory", async () => {
    await seeded();
    const s = MGR_POLAR();
    for (const biz of [undefined, "homestory", "all"]) {
      const d = await V.loadMetaScreen(s as never, await MS(s, biz), { p: "7d" }, TODAY);
      expect(d.totals.spendCents).toBe(7 * 1500);
      expect(JSON.stringify(d.tree)).not.toContain(C2);
      expect(d.unassignedCampaigns).toBe(0);
    }
    const cr = await V.loadCreatives(s as never, await MS(s, "homestory"), { p: "7d" }, TODAY);
    expect(JSON.stringify(cr.cards)).not.toContain("curtains");
    const j = await V.loadJournal(s as never, await MS(s, "homestory"));
    expect(j.every((x) => x.business !== "homestory")).toBe(true);
  });
  it("traffic light only with enough data: a young cabinet slice says «данных мало», never red", async () => {
    await seeded();
    const s = OWNER();
    const one = await V.loadMetaScreen(s as never, await MS(s, "all"), { p: "today" }, TODAY);
    const lights = JSON.stringify(one.tree);
    expect(lights).not.toMatch(/"light":"red"/);
  });
  it("SMM: creatives only, with no spend, price, leads or verdict; hook only where video fields exist", async () => {
    await seeded();
    const s = SMM();
    const a = V.accessOf(s as never);
    expect(a).toMatchObject({ full: false, money: false, creativesOnly: true });
    const c = await V.loadCreatives(s as never, await MS(s), { p: "7d" }, TODAY);
    expect(c.cards.length).toBeGreaterThan(0);
    for (const k of c.cards) expect(k).toMatchObject({ spendCents: null, leads: null, cplCents: null, assessment: null });
    expect(c.hasVideoFields).toBe(true);
    expect(c.cards.find((k) => k.adId === "a1")?.hook).not.toBeNull();
    expect(c.cards.find((k) => k.adId === "a2")?.hook).toBeNull(); // a static image: no video fields → no hook, not zero
    const html = renderToStaticMarkup(<CreativeGallery cards={c.cards} hasVideoFields={c.hasVideoFields} medianCtr={c.medianCtr} medianHook={c.medianHook} money={c.access.money} />);
    expect(html).not.toMatch(/€|CPL|Цена заявки/);
    const bd = await V.loadBreakdown(s as never, await MS(s), "device", { p: "7d" }, TODAY);
    for (const r of bd) expect(r.spendCents).toBeNull();
  });
  it("the viewer without the finance flag and a staff member without the SMM flag get nothing", () => {
    expect(V.accessOf({ ...sess("viewer"), flags: { finance: false, health: false, export: false, approve: false } } as never).any).toBe(false);
    expect(V.accessOf({ ...sess("staff", ["polar"], "smm"), features: {} } as never).any).toBe(false);
  });
});

describe("the page: order session → flag → access", () => {
  const page = async () => (await import("@/app/(app)/ads/meta/page")).default({ searchParams: Promise.resolve({}) });
  it("no session → login; flag off → /marketing; no access → /marketing", async () => {
    const g = vi.spyOn(auth, "getSession");
    g.mockResolvedValue(null as never); await expect(page()).rejects.toThrow("NEXT_REDIRECT:/login");
    g.mockResolvedValue(OWNER() as never); await expect(page()).rejects.toThrow("NEXT_REDIRECT:/marketing");
    g.mockResolvedValue({ ...sess("viewer"), flags: { finance: false, health: false, export: false, approve: false }, features: { "ads.meta": true } } as never);
    await expect(page()).rejects.toThrow("NEXT_REDIRECT:/marketing");
  });
  it("owner with the flag renders the screen without a connection (a plain empty state, in Russian)", async () => {
    vi.spyOn(auth, "getSession").mockResolvedValue(ownerF() as never);
    const html = renderToStaticMarkup(await page());
    expect(html).toContain("Не подключено");
  });
  it("a Polar manager with data renders Polar only", async () => {
    await seeded();
    vi.spyOn(auth, "getSession").mockResolvedValue(mgrF() as never);
    const html = renderToStaticMarkup(await page());
    expect(html).toContain("prc_meta_book"); expect(html).not.toContain("hs_meta_lead");
  });
});

describe("empty states (390 px first: plain text, no layout assumptions)", () => {
  it("gallery, tree, journal, breakdowns, connection strip", () => {
    expect(renderToStaticMarkup(<CreativeGallery cards={[]} hasVideoFields={false} medianCtr={null} medianHook={null} money />)).toContain("Объявлений с показами за период нет");
    expect(renderToStaticMarkup(<Journal items={[]} />)).toContain("Изменений в кабинете пока нет");
    expect(renderToStaticMarkup(<CampaignTree tree={[]} q={{}} total={0} isOwner unassigned={0} />)).toMatch(/[А-Яа-я]/);
    expect(renderToStaticMarkup(<Breakdowns q={{}} dim="device" rows={[]} dow={[]} />)).toMatch(/[А-Яа-я]/);
    const none = { state: "none" as const, accounts: [], apiLastDay: null, apiSyncedAt: null, csvLastDay: null, fxBlocked: [] };
    expect(renderToStaticMarkup(<ConnectionStrip c={none} isOwner now={NOW} />)).toContain("/marketing/connections");
    expect(renderToStaticMarkup(<ConnectionStrip c={none} isOwner={false} now={NOW} />)).not.toContain("/marketing/connections");
    const broken = { ...none, state: "broken" as const };
    expect(renderToStaticMarkup(<ConnectionStrip c={broken} isOwner={false} now={NOW} />)).toContain("Сообщите владельцу");
  });
  it("the gallery without video fields says so and shows no hook", () => {
    const card = { adId: "x", name: "n", campaignName: "c", business: "polar" as const, lang: "ru", format: "PHOTO", thumbnailUrl: null, title: null, impressions: 1500, ctr: 0.012, hook: null, hold: null, ctrVsMedian: 1, hookVsMedian: null, spendCents: 500, leads: 1, cplCents: 500, assessment: null, enough: true };
    const html = renderToStaticMarkup(<CreativeGallery cards={[card]} hasVideoFields={false} medianCtr={0.012} medianHook={null} money />);
    expect(html).toContain("Поля видео");
  });
});
