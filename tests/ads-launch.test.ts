/**
 * Запуск рекламы из панели (перенос из Social Assist) поверх поддельного Graph API: настоящих вызовов нет.
 * Сначала отказы: чужой бизнес, кабинет другого бренда, стоп, потолки, режим «Только тест», текст с обещанием лечения, правка после запроса.
 * Потом путь: черновик → «Да» владельца → всё создано НА ПАУЗЕ → второе «Да» → включено (кампания последней) → «Пауза».
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { connectedCabinets, useMeta, OWNER_ID } from "./meta-setup";
import { fakeMeta, metaServer, type Call } from "./fixtures/meta/fake";
import { forceFlag, owner, approver, author, hsManager, MGR_APPROVER, MGR_AUTHOR, MGR_HS } from "./ads-actions-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsSyncMeta: "ads-sync-meta" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }), headers: async () => new Headers({ "user-agent": "t", "x-nonce": "n" }) }));

let dbm: typeof import("@/lib/db"), L: typeof import("@/lib/ads/launch/service"), AP: typeof import("@/lib/approvals/service"), http: typeof import("@/lib/integrations/http"), F: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const launch = async (id: string) => (await D().select().from(dbm.schema.adsLaunches).where(eq(dbm.schema.adsLaunches.id, id)))[0]!;
const approval = async (id: string) => (await D().select().from(dbm.schema.approvals).where(eq(dbm.schema.approvals.id, id)))[0]!;
const today = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(new Date());
const plus = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Stateful writes of the fake: created objects, their status and budget. Everything else answers like the read-only fake. */
function writeServer(o: { failOn?: string } = {}) {
  const base = fakeMeta(metaServer({}));
  const objs = new Map<string, Record<string, string>>();
  const writes: Call[] = [];
  let n = 100;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-fb-trace-id": `t${n}` } });
  const f = async (input: URL | string | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input : input.url);
    const method = init?.method ?? "GET";
    const params: Record<string, string> = {};
    url.searchParams.forEach((v, k) => { params[k] = v; });
    if (init?.body instanceof URLSearchParams) init.body.forEach((v, k) => { params[k] = v; });
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    if (method === "POST") {
      writes.push({ method, path, params, token: params.access_token ?? null });
      const edge = path.split("/")[1];
      if (o.failOn && (edge === o.failOn || path === o.failOn)) return json({ error: { message: "Invalid parameter (targeting)", code: 100 } }, 400);
      if (edge === "adimages") return json({ images: { "x.jpg": { hash: "imghash1" } } });
      if (edge && ["campaigns", "adsets", "adcreatives", "ads"].includes(edge)) { const id = `${edge}-${n++}`; objs.set(id, { status: params.status ?? "", daily_budget: params.daily_budget ?? "" }); return json({ id }); }
      const ob = objs.get(path);
      if (ob) { if (params.status) ob.status = params.status; return json({ success: true }); }
      return json({ error: { message: "Unknown", code: 100 } }, 400);
    }
    const ob = objs.get(path);
    if (ob) return json({ id: path, ...ob });
    return base.fetch(input, init);
  };
  return { fetch: f as unknown as typeof fetch, writes, objs };
}

async function setup(o: { mode?: "off" | "test" | "live"; isTest?: boolean; bind?: "polar" | "homestory" | null; ceiling?: number | null; monthly?: number; failOn?: string } = {}) {
  await useMeta();
  await connectedCabinets();
  await D().insert(dbm.schema.users).values([
    { id: MGR_APPROVER, email: "ap@test.local", name: "Анна", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"], canApprove: true, approveLimitCents: 1_000_000 },
    { id: MGR_AUTHOR, email: "au@test.local", name: "Пётр", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"] },
    { id: MGR_HS, email: "hs@test.local", name: "Ира", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"], canApprove: true, approveLimitCents: 100_000 },
  ]).onConflictDoNothing();
  await D().update(dbm.schema.adAccounts).set({ mutationsMode: o.mode ?? "live", isTest: o.isTest ?? false, defaultBusiness: o.bind === undefined ? "polar" : o.bind, payerEntity: "SIA Polar" }).where(sql`external_id = 'act_111'`);
  if (o.ceiling !== null) {
    for (const b of ["polar", "homestory"] as const) await D().insert(dbm.schema.marketingTargets).values({ business: b, metric: "budget", monthlyBudgetCents: o.monthly ?? 100_000, dailyCapCents: o.ceiling ?? 3_000, validFrom: "2026-01-01" });
  }
  await forceFlag("ads.actions", true);
  await D().insert(dbm.schema.socialConnections).values([
    { business: "polar", channel: "facebook", externalId: "page-polar", username: "Polar Recovery Club", status: "active" },
    { business: "polar", channel: "instagram", externalId: "ig-polar", username: "polar.lv", status: "active" },
    { business: "homestory", channel: "facebook", externalId: "page-hs", username: "HomeStory", status: "active" },
  ]);
  const st = await import("@/lib/storage");
  const key = `t/launch-${Math.random()}.jpg`;
  await st.putObject(key, Buffer.from("jpeg-bytes"), "image/jpeg");
  const [asset] = await D().insert(dbm.schema.assets).values({ kind: "image", storageKey: key, mime: "image/jpeg", bytes: 10 }).returning();
  const [post] = await D().insert(dbm.schema.posts).values({ business: "polar", format: "carousel", brief: "Купель утром", caption: "Утренний ритуал холода в Piņķi.", outputAssetIds: [asset!.id] }).returning();
  const [hsPost] = await D().insert(dbm.schema.posts).values({ business: "homestory", format: "carousel", brief: "Шторы", caption: "Шторы", outputAssetIds: [asset!.id] }).returning();
  const server = writeServer({ failOn: o.failOn });
  http.setMetaFetch(server.fetch);
  return { server, assetId: asset!.id, postId: post!.id, hsPostId: hsPost!.id };
}

const spec = (assetId: string, p: Record<string, unknown> = {}) => ({
  campaignName: "prc_meta_traffic_pinki_ru_ritual_2612", primaryText: "Утренний ритуал холода в Piņķi. Запишитесь на первое погружение.", headline: "Ритуал холода", cta: "BOOK_NOW" as const,
  link: "https://polar.lv/ritual", imageAssetId: assetId, countries: ["LV"], dailyBudgetCents: 500, startDate: today(), endDate: plus(today(), 6), ...p,
});

beforeAll(async () => {
  dbm = await import("@/lib/db"); L = await import("@/lib/ads/launch/service"); AP = await import("@/lib/approvals/service");
  http = await import("@/lib/integrations/http"); F = await import("@/lib/auth/flags");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); F.clearFeatureFlagCache(); });
afterEach(() => { http.setMetaFetch(null); F.clearFeatureFlagCache(); });

describe("запуск: отказы до любого вызова Meta", () => {
  it("менеджер другого бизнеса не готовит запуск Polar; кабинет другого бренда не годится; картинка чужого бизнеса не годится", async () => {
    const { server, assetId, postId } = await setup();
    await expect(L.saveLaunch(hsManager(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) })).rejects.toThrow(/менеджер этого бизнеса/);
    await D().update(dbm.schema.adAccounts).set({ defaultBusiness: "homestory" }).where(sql`external_id = 'act_111'`);
    await expect(L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) })).rejects.toThrow(/не привязан/);
    await D().update(dbm.schema.adAccounts).set({ defaultBusiness: null }).where(sql`external_id = 'act_111'`);
    await expect(L.saveLaunch(owner(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) })).rejects.toThrow(/не привязан/);
    expect(server.writes).toHaveLength(0);
  });

  it("аварийный стоп, потолок в день, бюджет месяца, режим «Только тест» и «Выключено» блокируют запрос решения", async () => {
    const { server, assetId, postId } = await setup({ ceiling: 3_000, monthly: 50_000 });
    const big = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId, { dailyBudgetCents: 4_000 }) });
    await expect(L.requestCreate(author(), big.id)).rejects.toThrow(/потолка/);
    const long = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId, { dailyBudgetCents: 2_500, endDate: plus(today(), 29) }) });
    await expect(L.requestCreate(author(), long.id)).rejects.toThrow(/бюджета месяца/);
    await D().update(dbm.schema.adAccounts).set({ mutationsMode: "test" }).where(sql`external_id = 'act_111'`);
    const mid = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId, { dailyBudgetCents: 1_000 }) });
    await expect(L.requestCreate(author(), mid.id)).rejects.toThrow(/Только тест/);
    await D().update(dbm.schema.adAccounts).set({ mutationsMode: "off" }).where(sql`external_id = 'act_111'`);
    const ok = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    await expect(L.requestCreate(author(), ok.id)).rejects.toThrow(/выключены/);
    await D().update(dbm.schema.adAccounts).set({ mutationsMode: "live" }).where(sql`external_id = 'act_111'`);
    const K = await import("@/lib/ads/actions/killswitch");
    await K.setKillSwitch(approver(), "polar", "проверка стопа");
    await expect(L.requestCreate(author(), ok.id)).rejects.toThrow(/аварийный стоп/);
    expect(server.writes).toHaveLength(0);
  });

  it("без потолков запуск невозможен; без права ads_management у ключа — тоже", async () => {
    const { assetId, postId } = await setup({ ceiling: null });
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    await expect(L.requestCreate(author(), l.id)).rejects.toThrow(/потолок в день/);
    await D().update(dbm.schema.integrationCredentials).set({ scopes: ["ads_read"] });
    await expect(L.requestCreate(author(), l.id)).rejects.toThrow(/ads_management/);
  });

  it("обещание лечения в тексте Polar — не отправляется", async () => {
    const { server, assetId, postId } = await setup();
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId, { primaryText: "Холод лечит спину и укрепляет иммунитет. Приходите!" }) });
    await expect(L.requestCreate(author(), l.id)).rejects.toThrow(/лечения/);
    expect(server.writes).toHaveLength(0);
  });

  it("решение принимает только владелец (риск высокий), с сайта; правка после запроса делает решение недействительным", async () => {
    const { server, assetId, postId } = await setup();
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    expect((await launch(l.id)).spec.link).toMatch(/utm_source=meta&utm_medium=paid_social/);
    const r = await L.requestCreate(author(), l.id);
    const ap = await approval(r.approvalId);
    expect(ap.kind).toBe("ads.create");
    expect(ap.risk).toBe("high");
    expect(ap.amountCents).toBe(500 * 7);
    await expect(AP.decide({ userId: MGR_APPROVER }, r.approvalId, "approve")).rejects.toThrow();
    await expect(AP.decide({ userId: OWNER_ID }, r.approvalId, "approve", { via: "telegram" })).rejects.toThrow();
    await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId, { headline: "Другой заголовок" }) }, l.id);
    expect((await approval(r.approvalId)).status).toBe("superseded");
    expect((await launch(l.id)).status).toBe("draft");
    expect(server.writes).toHaveLength(0);
  });

  it("стоп включили, пока решение ждало: после «Да» ничего не отправлено", async () => {
    const { server, assetId, postId } = await setup();
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    const r = await L.requestCreate(author(), l.id);
    const K = await import("@/lib/ads/actions/killswitch");
    await K.setKillSwitch(approver(), "polar", "проверка стопа");
    const d = await AP.decide({ userId: OWNER_ID }, r.approvalId, "approve");
    expect(d.settled).not.toBe("done");
    expect(server.writes).toHaveLength(0);
    expect((await launch(l.id)).status).toBe("draft");
  });
});

describe("запуск: путь до показа", () => {
  it("«Да» владельца создаёт всё НА ПАУЗЕ; второе «Да» включает объявление, группу, затем кампанию; «Пауза» — сразу", async () => {
    const { server, assetId, postId } = await setup();
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    const r = await L.requestCreate(author(), l.id);
    const d = await AP.decide({ userId: OWNER_ID }, r.approvalId, "approve");
    expect(d.settled).toBe("done");
    const made = await launch(l.id);
    expect(made.status).toBe("created");
    expect(made.campaignId && made.adsetId && made.creativeId && made.adId).toBeTruthy();
    const paths = server.writes.map((w) => w.path);
    expect(paths).toEqual(["act_111/adimages", "act_111/campaigns", "act_111/adsets", "act_111/adcreatives", "act_111/ads"]);
    for (const w of server.writes.filter((x) => ["act_111/campaigns", "act_111/adsets", "act_111/ads"].includes(x.path))) expect(w.params.status).toBe("PAUSED");
    expect(server.writes.some((w) => w.params.status === "ACTIVE")).toBe(false);
    const set = server.writes.find((w) => w.path === "act_111/adsets")!.params;
    expect(set.daily_budget).toBe("500");
    expect(set.end_time).toBeTruthy();
    expect(JSON.parse(set.targeting).geo_locations.countries).toEqual(["LV"]);
    expect(set.dsa_payor).toBe("SIA Polar");
    const cr = JSON.parse(server.writes.find((w) => w.path === "act_111/adcreatives")!.params.object_story_spec);
    expect(cr.page_id).toBe("page-polar");
    expect(cr.instagram_user_id).toBe("ig-polar");
    expect(server.writes.find((w) => w.path === "act_111/adcreatives")!.params.url_tags).toMatch(/utm_source=meta/);
    // the token never lands in the steps / journal
    expect(JSON.stringify(made.steps)).not.toMatch(/SECRETTAIL/);

    const n0 = server.writes.length;
    const r2 = await L.requestLaunch(author(), l.id);
    expect((await approval(r2.approvalId)).kind).toBe("ads.launch");
    expect((await AP.decide({ userId: OWNER_ID }, r2.approvalId, "approve")).settled).toBe("done");
    const act = server.writes.slice(n0);
    expect(act.map((w) => [w.path, w.params.status])).toEqual([[made.adId, "ACTIVE"], [made.adsetId, "ACTIVE"], [made.campaignId, "ACTIVE"]]);
    expect((await launch(l.id)).status).toBe("active");

    await expect(L.pauseLaunch(hsManager(), l.id)).rejects.toThrow(/не найден/);
    await L.pauseLaunch(author(), l.id);
    expect(server.writes.at(-1)).toMatchObject({ path: made.campaignId, params: { status: "PAUSED" } });
    expect((await launch(l.id)).status).toBe("paused");
    const audit = await D().select().from(dbm.schema.auditLog).where(eq(dbm.schema.auditLog.entityId, l.id));
    expect(audit.length).toBeGreaterThanOrEqual(5);
  });

  it("Meta отказала на группе: «Не создано», кампания на паузе остаётся, объявление не создаётся, повторов нет", async () => {
    const { server, assetId, postId } = await setup({ failOn: "adsets" });
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    const r = await L.requestCreate(author(), l.id);
    await AP.decide({ userId: OWNER_ID }, r.approvalId, "approve");
    const x = await launch(l.id);
    expect(x.status).toBe("create_failed");
    expect(x.campaignId).toBeTruthy();
    expect(x.adId).toBeNull();
    expect(x.errorRedacted).toMatch(/Meta отказала/);
    expect(server.writes.filter((w) => w.path === "act_111/adsets")).toHaveLength(1);
    expect(server.writes.some((w) => w.path === "act_111/ads")).toBe(false);
  });

  it("бюджет группы поменяли в кабинете после создания: включение не отправляется", async () => {
    const { server, assetId, postId } = await setup();
    const l = await L.saveLaunch(author(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId) });
    await AP.decide({ userId: OWNER_ID }, (await L.requestCreate(author(), l.id)).approvalId, "approve");
    const made = await launch(l.id);
    server.objs.get(made.adsetId!)!.daily_budget = "9000";
    const n0 = server.writes.length;
    await AP.decide({ userId: OWNER_ID }, (await L.requestLaunch(author(), l.id)).approvalId, "approve");
    expect(server.writes.length).toBe(n0);
    expect((await launch(l.id)).status).toBe("created");
    expect((await launch(l.id)).errorRedacted).toMatch(/Бюджет группы/);
  });

  it("владелец сам готовит и сам утверждает (последняя кнопка его); тестовый кабинет в режиме «Только тест» — до 5 € в день", async () => {
    const { server, assetId, postId } = await setup({ mode: "test" });
    const l = await L.saveLaunch(owner(), { business: "polar", accountId: "act_111", postId, spec: spec(assetId, { dailyBudgetCents: 500 }) });
    const r = await L.requestCreate(owner(), l.id);
    expect((await approval(r.approvalId)).requestedBy).toBeNull();
    expect((await AP.decide({ userId: OWNER_ID }, r.approvalId, "approve")).settled).toBe("done");
    expect((await launch(l.id)).status).toBe("created");
    expect(server.writes.length).toBe(5);
  });
});

describe("модель запуска (без базы)", () => {
  it("потолки, месяц, валюта, режим", async () => {
    const M = await import("@/lib/ads/launch/model");
    const s = { ...spec("00000000-0000-4000-8000-000000000001"), objective: "traffic", description: "", radius: null, ageMin: 18, ageMax: 65, genders: [], pageId: "p", instagramUserId: null, beneficiary: "Polar", payer: "SIA" } as never;
    const base = { spec: s, currency: "EUR", mode: "live" as const, isTestAccount: false, stopped: false, ceilingDailyCents: 3000, monthlyBudgetCents: 100_000, businessDailyCents: 2_000, monthSpentCents: 0, activating: false, today: today() };
    expect(M.planLaunch(base).blockers).toEqual([]);
    expect(M.planLaunch({ ...base, businessDailyCents: 2_600 }).blockers.join()).toMatch(/потолка/);
    expect(M.planLaunch({ ...base, currency: "USD" }).blockers.join()).toMatch(/USD/);
    expect(M.planLaunch({ ...base, monthSpentCents: 99_000 }).blockers.join()).toMatch(/бюджета месяца/);
    expect(M.planLaunch({ ...base, mode: "off" }).blockers.join()).toMatch(/выключены/);
    expect(M.campaignParams(s).status).toBe("PAUSED");
    expect(M.adParams(s, "s", "c").status).toBe("PAUSED");
    expect(M.specProblems({ ...(s as object), link: "http://x.lv" } as never, today()).join()).toMatch(/https/);
  });
});
