/** Пакет F с базой: импорт и скоуп рекламы, запуск анализа (один активный, ручной режим, ИИ-фикстура), гипотезы → Лаборатория,
 * A/B контента (цикл поста → метрики → вердикт → урок), SEO-запуски (права, один активный, задачи), правила Автопилота, права. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: { adsAnalysis: "ads-analysis", seoAudit: "seo-audit" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let ads: typeof import("@/lib/ads");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let owner: import("@/lib/auth").Session, polarMgr: import("@/lib/auth").Session, smm: import("@/lib/auth").Session;
const D = () => dbm.db();
const S = () => dbm.schema;
const DAY = 86_400_000;
const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const TODAY = ymd(Date.now());
const noDispatch = async () => undefined;

beforeAll(async () => {
  dbm = await import("@/lib/db"); auth = await import("@/lib/auth"); ads = await import("@/lib/ads");
  client = await import("@/lib/ai/client"); envm = await import("@/lib/env");
  await import("@/lib/content/rules");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate lab_items, lab_measurements, lab_reports, lab_bindings, design_lessons, approvals, posts, media_insights, ads_ad_daily, ads_activity, ads_analysis_runs, ads_backtests, seo_audit_runs restart identity cascade`);
  client.setFixtureClient(null);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  const [m] = await D().insert(S().users).values({ email: "m@t.l", name: "Анна", passwordHash: "x", role: "manager", job: "manager", businesses: ["polar"] }).returning();
  const [s] = await D().insert(S().users).values({ email: "s@t.l", name: "Мария", passwordHash: "x", role: "staff", job: "smm", businesses: ["polar"] }).returning();
  owner = await auth.sessionFromUser(o); polarMgr = await auth.sessionFromUser(m); smm = await auth.sessionFromUser(s);
});

function adRows(business: string, n = 14, opts: { freq?: number; spend?: number; leads?: number } = {}) {
  return Array.from({ length: n }, (_, i) => ({
    date: ymd(Date.now() - (i + 1) * DAY), campaignId: `${business}-c`, campaignName: `${business} кампания`, adsetId: null, adId: `${business}-a`, adName: `${business} объявление`, creativeName: null,
    spendCents: Math.round((opts.spend ?? 15) * 100), impressions: 3000, reach: 2000, clicks: 50, purchases: 0, purchaseValueCents: 0, leads: opts.leads ?? 1, frequency: opts.freq ?? 4.6, currency: "EUR",
  }));
}

describe("реклама: импорт и скоуп", () => {
  it("повторная загрузка тех же дней обновляет строки, а не удваивает", async () => {
    const rows = adRows("polar", 5);
    expect(await ads.importAdRows(rows, { business: "polar" })).toMatchObject({ inserted: 5, updated: 0 });
    expect(await ads.importAdRows(rows.map((r) => ({ ...r, spendCents: r.spendCents + 100 })), { business: "polar" })).toMatchObject({ inserted: 0, updated: 5 });
    const [{ n }] = (await D().execute(sql`select count(*)::int n from ads_ad_daily`)) as unknown as { n: number }[];
    expect(n).toBe(5);
  });
  it("менеджер Polar не видит строки HomeStory и нераспределённые; владелец видит всё", async () => {
    await ads.importAdRows(adRows("polar", 3), { business: "polar" });
    await ads.importAdRows(adRows("homestory", 3), { business: "homestory" });
    await ads.importAdRows(adRows("none", 3), { business: null });
    const mine = await ads.loadAdReport(polarMgr, { days: 30 });
    expect(mine.report.campaigns.map((c) => c.campaignId)).toEqual(["polar-c"]);
    expect(mine.report.unassigned).toEqual([]);
    const all = await ads.loadAdReport(owner, { days: 30 });
    expect(all.report.campaigns).toHaveLength(3);
    expect(all.report.unassigned.map((u) => u.campaignId)).toEqual(["none-c"]);
  });
  it("привязать кампанию к бренду может только человек с двумя брендами; запись в аудите", async () => {
    await ads.importAdRows(adRows("none", 2), { business: null });
    await expect(ads.assignCampaign(polarMgr, "none-c", "polar")).rejects.toThrow();
    expect(await ads.assignCampaign(owner, "none-c", "homestory")).toBe(2);
    const r = await ads.loadAdReport(polarMgr, { days: 30 });
    expect(r.report.campaigns).toHaveLength(0);
  });
});

describe("анализ рекламы", () => {
  it("повторный клик возвращает идущий запуск, второй не создаётся", async () => {
    await ads.importAdRows(adRows("polar"), { business: "polar" });
    const dispatch = vi.fn(noDispatch);
    const a = await ads.startAnalysis(owner, { business: "polar", days: 30, dispatch });
    const b = await ads.startAnalysis(owner, { business: "polar", days: 30, dispatch });
    expect(b.reused).toBe(true);
    expect(b.run.id).toBe(a.run.id);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });
  it("мало данных: запуск «готово» без вызова модели и без гипотез", async () => {
    await ads.importAdRows(adRows("polar", 3, { spend: 2 }), { business: "polar" });
    const f = fixture(() => { throw new Error("модель не должна вызываться"); });
    client.setFixtureClient(f.client);
    const { run } = await ads.startAnalysis(owner, { business: "polar", days: 30, dispatch: noDispatch });
    const done = await ads.executeAnalysis(run.id);
    expect(done.status).toBe("done");
    expect((done.result as { enoughData: boolean }).enoughData).toBe(false);
    expect(f.calls).toHaveLength(0);
    expect(await D().select().from(S().approvals)).toHaveLength(0);
  });
  it("без ключа ИИ: правила посчитаны, шаг ИИ уходит человеку, гипотезы правил идут на согласование", async () => {
    delete process.env.ANTHROPIC_API_KEY; envm.resetEnvCache();
    await ads.importAdRows(adRows("polar"), { business: "polar" });
    const { run } = await ads.startAnalysis(owner, { business: "polar", days: 30, dispatch: noDispatch });
    const r = await ads.executeAnalysis(run.id);
    expect(r.status).toBe("manual");
    const res = r.result as { mode: string; hypotheses: unknown[]; manualTaskId?: string | null };
    expect(res.mode).toBe("manual");
    expect(res.hypotheses.length).toBeGreaterThan(0);
    const aps = await D().select().from(S().approvals).where(eq(S().approvals.kind, "ads.hypothesis"));
    expect(aps).toHaveLength(1);
  });
  it("ИИ-фикстура → гипотезы → «в Лабораторию» создаёт идею и эксперимент с метрикой цены заявки", async () => {
    await ads.importAdRows(adRows("polar"), { business: "polar" });
    const rules = ads.analyzeByRules((await ads.loadAdReport(owner, { days: 30, business: "polar" })).report);
    const f = fixture(() => ({ summary: ["Частота показов высокая."], hypotheses: rules.hypotheses }));
    client.setFixtureClient(f.client);
    const { run } = await ads.startAnalysis(owner, { business: "polar", days: 30, dispatch: noDispatch });
    const done = await ads.executeAnalysis(run.id);
    expect(done.status).toBe("done");
    expect(f.calls).toHaveLength(1);
    const [ap] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "ads.hypothesis"));
    expect(ap.status).toBe("pending");
    const { decideApproval, settleApproval } = await import("@/lib/approvals/service");
    const { withTx } = await import("@/lib/mutate");
    await withTx((tx) => decideApproval(tx, ap.id, "approve", { kind: "user", id: owner.userId }));
    expect(await settleApproval(ap.id)).toBe("done");
    const items = await D().select().from(S().labItems);
    expect(items.some((i) => i.kind === "idea")).toBe(true);
    const exp = items.find((i) => i.kind === "experiment");
    expect(exp).toBeTruthy();
    expect((exp!.data as { metric_key: string }).metric_key).toBe("polar.ads_cpl");
  });
  it("права: сотрудник SMM не запускает анализ; другой бренд закрыт", async () => {
    const { can } = await import("@/lib/auth/can");
    expect(can(smm, "ads.analyze")).toBe(false);
    expect(can(smm, "ads.read")).toBe(false);
    expect(can(polarMgr, "ads.analyze")).toBe(true);
    await expect(ads.startAnalysis(polarMgr, { business: "homestory", dispatch: noDispatch })).rejects.toThrow();
  });
});

describe("история действий и урок", () => {
  it("запись → до/после → урок идёт на согласование, а не включается сам", async () => {
    const rows = adRows("polar", 20, { leads: 1 }).map((r, i) => ({ ...r, leads: i < 7 ? 2 : 1 })); // последние 7 дней — больше заявок
    await ads.importAdRows(rows, { business: "polar" });
    const act = await ads.addActivity(owner, { business: "polar", category: "budget", objectType: "campaign", objectId: "polar-c", objectName: "polar кампания", occurredAt: ymd(Date.now() - 8 * DAY), what: "Бюджет 10 → 15 €" });
    const bt = await ads.runBacktest(owner, act.id);
    expect(["better", "unclear", "too_little_data"]).toContain(bt.verdict);
    if (bt.verdict === "better" || bt.verdict === "worse") {
      const l = await ads.proposeLesson(owner, bt.id);
      expect(l.status).toBe("candidate");
      expect((await D().select().from(S().approvals).where(eq(S().approvals.kind, "content.lesson"))).length).toBe(1);
    } else {
      await expect(ads.proposeLesson(owner, bt.id)).rejects.toThrow();
    }
  });
});

describe("A/B контента: цикл", () => {
  it("два поста → срезы по дням → вердикт кодом → кандидат урока и решение; урок включается после утверждения", async () => {
    const { createContentExperiment, syncContentAb, evaluateContentAb, lessonAfterClose } = await import("@/lib/lab/content-ab");
    const lab = await import("@/lib/lab");
    const [pa] = await D().insert(S().posts).values({ business: "polar", format: "carousel", caption: "A" }).returning();
    const [pb] = await D().insert(S().posts).values({ business: "polar", format: "carousel", caption: "B" }).returning();
    const item = await createContentExperiment(owner, { title: "Крюк-вопрос", business: "polar", change: "hook", metric: "save_rate", postAId: pa.id, postBId: pb.id });
    // один пост не может быть в двух живых тестах
    await expect(createContentExperiment(owner, { title: "Дубль", business: "polar", change: "hook", metric: "save_rate", postAId: pa.id, postBId: null })).rejects.toThrow(/уже участвует/);
    // посты разных брендов нельзя сравнивать
    const [ph] = await D().insert(S().posts).values({ business: "homestory", format: "post", caption: "H" }).returning();
    await expect(createContentExperiment(owner, { title: "Чужой", business: "polar", change: "hook", metric: "save_rate", postAId: ph.id, postBId: null })).rejects.toThrow(/одного бренда/);

    const T0 = new Date(Date.now() - 8 * DAY);
    await lab.requestMove(owner, item.id, "plan");
    await lab.requestMove(owner, item.id, "running", { now: T0 });
    const ins = (id: string, igId: string, saves: number) => D().insert(S().mediaInsights).values({ igMediaId: igId, postId: id, reach: 4000, saves, shares: 0, interactions: saves }).onConflictDoUpdate({ target: S().mediaInsights.igMediaId, set: { reach: 4000, saves } });
    await ins(pa.id, "ig-a", 80); await ins(pb.id, "ig-b", 160);
    for (let k = 1; k <= 4; k++) await syncContentAb(item.id, new Date(T0.getTime() + k * DAY));
    const rows = await D().select().from(S().labMeasurements).where(eq(S().labMeasurements.itemId, item.id));
    expect(rows.filter((r) => r.variant === "A")).toHaveLength(4);
    expect(rows.filter((r) => r.variant === "B")).toHaveLength(4);
    const [cur] = await D().select().from(S().labItems).where(eq(S().labItems.id, item.id));
    const v = evaluateContentAb(cur, rows, new Date(T0.getTime() + 5 * DAY));
    expect(v?.verdict).toBe("works");
    expect(v?.winner).toBe("B");
    const { withTx } = await import("@/lib/mutate");
    const lessonId = await withTx((tx) => lessonAfterClose(tx, cur, { kind: "user", id: owner.userId }));
    expect(lessonId).toBeTruthy();
    const [les] = await D().select().from(S().designLessons).where(eq(S().designLessons.id, lessonId!));
    expect(les.status).toBe("candidate");
    expect(les.area).toBe("caption");
    const [ap] = await D().select().from(S().approvals).where(eq(S().approvals.kind, "content.lesson"));
    const { decideApproval, settleApproval } = await import("@/lib/approvals/service");
    await withTx((tx) => decideApproval(tx, ap.id, "approve", { kind: "user", id: owner.userId }));
    await settleApproval(ap.id);
    const [after] = await D().select().from(S().designLessons).where(eq(S().designLessons.id, lessonId!));
    expect(after.status).toBe("active");
    // повторное закрытие не плодит второй урок
    const [fresh] = await D().select().from(S().labItems).where(eq(S().labItems.id, item.id));
    expect(await withTx((tx) => lessonAfterClose(tx, fresh, { kind: "user", id: owner.userId }))).toBe(lessonId);
  });
});

describe("SEO: запуски и задачи", () => {
  it("права seo.run: менеджер и SMM могут, чужой бренд закрыт; повторный клик не создаёт второй запуск", async () => {
    const seo = await import("@/lib/seo/runs");
    const { can } = await import("@/lib/auth/can");
    expect(can(smm, "seo.run")).toBe(true);
    const d = vi.fn(async () => undefined);
    const a = await seo.startSeoAudit(smm, { business: "polar", url: "demo.example" }, { dispatch: d });
    const b = await seo.startSeoAudit(smm, { business: "polar", url: "https://demo.example/" }, { dispatch: d });
    expect(b.reused).toBe(true);
    expect(b.run.id).toBe(a.run.id);
    expect(d).toHaveBeenCalledTimes(1);
    await expect(seo.startSeoAudit(smm, { business: "homestory", url: "https://demo.example" }, { dispatch: d })).rejects.toThrow(/доступа/);
    await expect(seo.startSeoAudit(smm, { business: "polar", url: "http://demo.example" }, { dispatch: d })).rejects.toThrow(/https/);
    expect(await seo.getSeoRun(polarMgr, a.run.id)).toBeTruthy();
  });
  it("обход на фикстуре → отчёт, оценка, сравнение с прошлым запуском, задачи один раз", async () => {
    const seo = await import("@/lib/seo/runs");
    const site: Record<string, string> = {
      "/robots.txt": "User-agent: *\nAllow: /\n", "/": "<html><head></head><body><a href=\"/a\">a</a></body></html>", "/a": "<html lang=\"lv\"><head><title>A</title></head><body><h1>A</h1></body></html>",
    };
    const deps = { fetchDocument: async (u: string) => { const p = new URL(u).pathname; const body = site[p]; return { status: body === undefined ? 404 : 200, finalUrl: u, contentType: p === "/robots.txt" ? "text/plain" : "text/html", body: body ?? "", redirectCount: 0, xRobotsTag: null }; } };
    const first = await seo.startSeoAudit(owner, { business: "polar", url: "https://demo.example" }, { dispatch: noDispatch });
    const done = await seo.executeSeoAudit(first.run.id, { deps });
    expect(done.status).toBe("done");
    expect(done.score).toBeGreaterThanOrEqual(0);
    const second = await seo.startSeoAudit(owner, { business: "polar", url: "https://demo.example" }, { dispatch: noDispatch });
    expect(second.run.previousRunId).toBe(first.run.id);
    site["/"] = "<html lang=\"lv\"><head><title>Главная страница магазина</title><meta name=\"viewport\" content=\"width=device-width\"></head><body><h1>Главная</h1><a href=\"/a\">a</a></body></html>";
    await seo.executeSeoAudit(second.run.id, { deps });
    const v = await seo.seoView(owner, second.run.id);
    expect(v?.diff?.fixedIssues).toContain("title-missing");
    const t1 = await seo.createSeoTasks(owner, first.run.id);
    expect(t1.created).toBeGreaterThan(0);
    const t2 = await seo.createSeoTasks(owner, first.run.id);
    expect(t2.created).toBe(0);
    expect(t2.existing).toBe(t1.created);
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "seo.audit_finished"));
    expect(ev).toHaveLength(2);
  });
  it("робот не может получить внутренний адрес: запуск падает с понятным текстом, а не с 500", async () => {
    const seo = await import("@/lib/seo/runs");
    const { run } = await seo.startSeoAudit(owner, { business: "polar", url: "https://localhost" }, { dispatch: noDispatch });
    const r = await seo.executeSeoAudit(run.id);
    expect(r.status).toBe("failed");
    expect(r.error).toBeTruthy();
    expect(r.error).not.toMatch(/ECONN|stack/i);
  });
});

describe("Автопилот: правила F", () => {
  it("правила зарегистрированы, есть в каталоге на русском в группах «Контент» и «Реклама», выключены и на низком уровне", async () => {
    const { getRule } = await import("@/lib/engine/registry");
    const { CATALOG, PROCESS_GROUPS, catalogByKey } = await import("@/lib/autopilot/catalog");
    expect(PROCESS_GROUPS).toEqual(expect.arrayContaining(["Контент", "Реклама"]));
    for (const key of ["ads.weekly_analysis", "ads.stale_data", "content.ab_missing_post", "seo.weekly_audit"]) {
      const rule = getRule(key)!;
      expect(rule, key).toBeTruthy();
      const meta = catalogByKey(key)!;
      expect(meta.title).toMatch(/[А-Яа-я]/);
      expect(meta.wave).toBe(5);
      expect(rule.defaultLevel).toBeLessThanOrEqual(1);
      expect(meta.maxLevel).toBe(rule.maxLevel);
    }
    expect(CATALOG.filter((m) => m.wave === 5).length).toBeGreaterThanOrEqual(4);
  });
  it("ads.stale_data ставит задачу один раз за неделю, когда свежих строк нет", async () => {
    const { getRule } = await import("@/lib/engine/registry");
    const rule = getRule("ads.stale_data")!;
    await ads.importAdRows(adRows("polar", 3).map((r, i) => ({ ...r, date: ymd(Date.now() - (10 + i) * DAY) })), { business: "polar" });
    const now = new Date(Date.parse(`${TODAY}T12:00:00Z`));
    const ctx = { rule, cfg: { key: rule.key, enabled: true, level: 1, params: {}, engine: true }, now } as never;
    const hits = await rule.sweep!(ctx);
    expect(hits).toHaveLength(1);
    await rule.runHit!(ctx, hits[0]);
    await rule.runHit!(ctx, hits[0]);
    const t = await D().select().from(S().tasks);
    expect(t.filter((x) => x.refKey?.startsWith("ads:stale"))).toHaveLength(1);
  });
});
