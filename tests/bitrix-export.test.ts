/**
 * Выгрузка из Bitrix24 по вебхуку (0059): те же пачки, что у сборщика в браузере (сверка с фикстурами), тот же импортёр, без событий и
 * уведомлений, повтор без дублей, режим «изменения с даты», продолжение прогона с курсора, лимиты и ошибки, файлы, вебхук (ключ
 * только шифротекстом, в ответах и журналах его нет), доступ только владельцу, страница и чек-лист.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";
import * as F from "./fixtures/bitrix/portal";
import * as FF from "./fixtures/bitrix/files";
import { HOOK, KEY, createPortal } from "./fixtures/bitrix/portal-server";
import * as webhookRoute from "@/app/api/import/bitrix/webhook/route";
import * as exportRoute from "@/app/api/import/bitrix/export/route";
import * as planRoute from "@/app/api/import/bitrix/plan/route";
import * as checklistRoute from "@/app/api/import/bitrix/checklist/route";
const ROUTES = { webhook: webhookRoute, export: exportRoute, plan: planRoute, checklist: checklistRoute } as unknown as Record<string, Record<string, (r: Request) => Promise<Response>>>;

useTestEnv();
const { enqueue, box } = vi.hoisted(() => ({ enqueue: vi.fn(async () => "job"), box: { s: null as Record<string, unknown> | null } }));
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue, boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
vi.mock("@/lib/auth", async (orig) => {
  const a = await orig<typeof import("@/lib/auth")>();
  return {
    ...a,
    getSession: async () => box.s,
    requireSession: async (min?: string) => {
      const s = box.s as { role: string } | null;
      if (!s) throw new a.HttpError(401, "Нужно войти");
      const rank: Record<string, number> = { viewer: 0, staff: 1, manager: 2, editor: 2, owner: 3 };
      if (rank[s.role] < rank[min ?? "viewer"]) throw new a.HttpError(403, "Недостаточно прав");
      return s as never;
    },
  };
});
vi.mock("@/lib/import/bitrix/importer", async (orig) => {
  const m = await orig<typeof import("@/lib/import/bitrix/importer")>();
  return { ...m, importBitrixBatch: vi.fn(m.importBitrixBatch) };
});

let dbm: typeof import("@/lib/db");
let imp: typeof import("@/lib/import/bitrix/importer");
let X: typeof import("@/lib/import/bitrix/export");
let REST: typeof import("@/lib/import/bitrix/rest");
let MIG: typeof import("@/lib/import/bitrix/migration");
const db = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "";

const owner = () => ({ userId: ownerId, role: "owner", name: "Глеб", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true }, features: {}, job: "owner" });
const manager = () => ({ ...owner(), userId: "00000000-0000-4000-8000-000000000009", role: "manager", job: "manager" });

async function seed() {
  await resetDb();
  await db().execute(sql`truncate bitrix_export_runs`);
  const [o] = await db().insert(S().users).values({ email: "owner@homestory.test", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  ownerId = o.id;
  box.s = owner();
}
const fastRest = (portal = createPortal(), o: Partial<ConstructorParameters<typeof REST.BitrixRest>[0]> = {}) => new REST.BitrixRest({ base: HOOK, fetch: portal.fetch, sleep: async () => {}, ...o });
const count = async (table: string, where = "true") => Number(((await db().execute(sql.raw(`select count(*)::int as n from ${table} where ${where}`))) as unknown as { n: number }[])[0].n);

/** Прогон до конца (несколько отрезков, если нужно). */
async function runAll(runId: string, deps: Parameters<typeof X.runBitrixExport>[1] = {}) {
  let r = await X.runBitrixExport(runId, deps), guard = 0;
  while (r.more && guard++ < 200) r = await X.runBitrixExport(runId, deps);
  return r;
}
const newRun = (o: Partial<Parameters<typeof X.createRun>[0]> = {}) => X.createRun({ mode: "full", userId: ownerId, withFiles: false, ...o });
const batches = () => (imp.importBitrixBatch as unknown as ReturnType<typeof vi.fn>).mock.calls as [string, Record<string, unknown>[]][];
const byKind = (kind: string) => batches().filter(([k]) => k === kind).flatMap(([, items]) => items);

async function snapshot() {
  const kinds = await db().execute(sql`select kind, count(*)::int n from external_refs where system = 'bitrix' group by kind order by kind`) as unknown as { kind: string; n: number }[];
  return {
    kinds, summary: await imp.bitrixSummary(),
    deals: await count("deals"), contacts: await count("contacts"), activities: await count("activities"), comments: await count("comments"),
    tasks: await count("tasks"), conversations: await count("conversations"), messages: await count("messages"), rows: await count("deal_product_rows"), companies: await count("companies"),
  };
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  imp = await import("@/lib/import/bitrix/importer");
  X = await import("@/lib/import/bitrix/export");
  REST = await import("@/lib/import/bitrix/rest");
  MIG = await import("@/lib/import/bitrix/migration");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { vi.clearAllMocks(); await seed(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("пачки те же, что у сборщика в браузере", () => {
  it("полная выгрузка отдаёт импортёру те же записи (виды и формы), что фикстуры portal.ts / files.ts", async () => {
    const portal = createPortal({ chats: true });
    const run = await newRun();
    const r = await runAll(run.id, { rest: fastRest(portal) });
    expect(r.status).toBe("done");
    // порядок видов: справочники и поля раньше записей
    const order = [...new Set(batches().map(([k]) => k))];
    expect(order).toEqual(["users", "statuses", "categories", "fields", "productSections", "products", "companies", "requisites", "bankDetails", "contacts", "leads", "deals", "productRows", "activities", "timelineComments", "smartItems", "olChats"].filter((k) => order.includes(k)));
    for (const k of ["fields", "deals", "contacts", "leads", "companies", "requisites", "bankDetails"]) expect(order.indexOf(k) >= 0, k).toBe(true);
    expect(order.indexOf("fields")).toBeLessThan(order.indexOf("deals"));
    expect(order.indexOf("categories")).toBeLessThan(order.indexOf("deals"));
    const same = (kind: string, want: readonly unknown[]) => expect(byKind(kind), kind).toEqual(want);
    same("users", F.users); same("statuses", F.statuses); same("categories", F.categories); same("fields", F.fields);
    same("productSections", F.productSections); same("products", F.products); same("companies", F.companies); same("requisites", F.requisites); same("bankDetails", F.bankDetails);
    same("contacts", F.contacts); same("leads", F.leads); same("deals", F.deals); same("productRows", F.productRows); same("activities", F.activities); same("timelineComments", F.timelineComments);
    // смарт-процесс: запись как в фикстуре + подписи
    expect(byKind("smartItems").map((s) => ({ entityTypeId: s.entityTypeId, item: s.item }))).toEqual(F.smartItems);
    expect(byKind("smartItems")[0]).toMatchObject({ _typeTitle: "Монтаж", _labels: { title: "Название" } });
    // открытые линии: сессия Instagram и WhatsApp → сообщения как у браузерного сборщика
    const chats = byKind("olChats") as unknown as { chatId: string; messages: { id: string; authorType: string; text: string; date: string; files?: unknown[] }[] }[];
    const ig = chats.find((c) => c.chatId === "3301")!;
    expect(ig).toMatchObject({ sessionId: "4401", dealExternalId: "102", channel: "instagram", title: "Instagram: Ilze K." });
    expect(ig.messages.map((m) => ({ id: String(m.id), authorType: m.authorType, text: m.text, date: m.date }))).toEqual(
      [...FF.igChat.messages].sort((a, b) => Number(a.id) - Number(b.id)).map((m) => ({ id: String(m.id), authorType: m.authorType, text: m.text, date: m.date })),
    );
    expect(ig.messages.find((m) => String(m.id) === "80005")!.files).toEqual([{ id: "77", name: "shtory.jpg", url: "/disk/downloadFile/77/?ncc=1", mime: "image/jpeg" }]);
    expect(chats.find((c) => c.chatId === "3302")).toMatchObject({ contactExternalId: "12", channel: "whatsappbyedna" });
    // каждая пачка проходит ту же схему, что и тело POST /api/import/bitrix
    const { BitrixBody } = await import("@/lib/import/bitrix/schemas");
    for (const [kind, items] of batches()) expect(BitrixBody.safeParse({ kind, items }).success, kind).toBe(true);
    // счётчики прогона
    const [row] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(row.status).toBe("done");
    expect(row.counts.deals).toMatchObject({ received: 2, saved: 2, failed: 0 });
    expect(row.counts.olChats).toMatchObject({ received: 2, failed: 0 });
    expect(row.counts.contacts.total).toBe(3);
    expect(row.requests).toBeGreaterThan(20);
  });

  it("в базе то же, что при прямом импорте фикстуры; повторная выгрузка ничего не задваивает; событий, уведомлений и ИИ нет", async () => {
    const portal = createPortal({ chats: true });
    await runAll((await newRun()).id, { rest: fastRest(portal) });
    const a = await snapshot();
    expect(a.deals).toBe(4); // сделки 101, 102 и заявки 56, 57 (заявка 55 стала сделкой 101)
    await runAll((await newRun()).id, { rest: fastRest(portal) });
    expect(await snapshot()).toEqual(a);
    expect(await count("domain_events")).toBe(0);
    expect(await count("notifications")).toBe(0);
    expect(await count("ai_runs")).toBe(0);
    const types = (await db().execute(sql`select distinct entity_type from audit_log`)) as unknown as { entity_type: string }[];
    expect(types.map((t) => t.entity_type).sort()).toEqual(["import"]);
    // прямой импорт тех же фикстур даёт то же состояние
    await seed();
    for (const [k, items] of F.ORDER) await imp.importBitrixBatch(k as never, structuredClone(items) as never);
    await imp.importBitrixBatch("olChats", [structuredClone(FF.igChat), structuredClone(FF.waChat)] as never);
    const b = await snapshot();
    expect({ ...b, kinds: b.kinds.filter((k) => k.kind !== "olChat") }).toEqual({ ...a, kinds: a.kinds.filter((k) => k.kind !== "olChat") });
    expect(b.messages).toBe(a.messages);
    expect(b.conversations).toBe(a.conversations);
  });

  it("читает только разрешённые методы и ничего не пишет в Bitrix", async () => {
    const portal = createPortal({ chats: true, files: true });
    await runAll((await newRun({ withFiles: true })).id, { rest: fastRest(portal) });
    const used = portal.methods();
    expect(used.length).toBeGreaterThan(15);
    for (const m of used) { expect(REST.isAllowedMethod(m), m).toBe(true); expect(m).not.toMatch(/\.(add|update|delete|set|send|start|finish|join|open)$/); }
    // у GET — только скачивание файлов
    expect(portal.calls.filter((c) => c.via === "get").every((c) => /\.php$|download|downloadFile/.test(c.method))).toBe(true);
  });
});

describe("режим «изменения с даты»", () => {
  it("фильтр DATE_MODIFY >=, справочники каталога не читаются, открытые линии — по созданию и закрытию", async () => {
    await runAll((await newRun()).id, { rest: fastRest(createPortal({ chats: true })) });
    vi.clearAllMocks();
    const portal = createPortal({ chats: true });
    const run = await newRun({ mode: "delta", since: "2025-01-01" });
    expect(run.sinceDay).toBe("2025-01-01");
    await runAll(run.id, { rest: fastRest(portal) });
    const calls = (m: string) => portal.calls.filter((c) => c.method === m && c.via === "direct");
    for (const m of ["crm.deal.list", "crm.contact.list", "crm.lead.list", "crm.company.list", "crm.requisite.list", "crm.requisite.bankdetail.list"]) {
      expect((calls(m)[0].params.filter as Record<string, unknown>)[">=DATE_MODIFY"], m).toBe("2025-01-01T00:00:00");
    }
    expect((calls("crm.activity.list")[0].params.filter as Record<string, unknown>)[">=LAST_UPDATED"]).toBe("2025-01-01T00:00:00");
    expect(calls("crm.product.list")).toHaveLength(0);
    expect(calls("crm.productsection.list")).toHaveLength(0);
    // отдаёт только изменённые с даты: сделка 102 (изменена 2025-02-10), не 101 (2024-03-10)
    expect(byKind("deals").map((d) => d.ID)).toEqual(["102"]);
    // комментарий 2024-03-04 старше даты — не берём
    expect(byKind("timelineComments")).toEqual([]);
    const sess = calls("imopenlines.v2.Session.list");
    expect(sess.some((c) => "dateCreateFrom" in c.params && String(c.params.dateCreateFrom).startsWith("2025-01-01"))).toBe(true);
    expect(sess.some((c) => "dateCloseFrom" in c.params && String(c.params.dateCloseFrom).startsWith("2025-01-01"))).toBe(true);
    // в базе по-прежнему две сделки
    expect(await count("deals")).toBe(4);
  });
  it("для режима нужна дата", async () => {
    await expect(X.createRun({ mode: "delta", since: "вчера", userId: ownerId })).rejects.toThrow("bad_since");
    expect(X.isDay("2026-12-16")).toBe(true);
    expect(X.isDay("2026-13-40")).toBe(false);
  });
  it("одновременно идёт один прогон", async () => {
    const a = await newRun();
    await expect(newRun()).rejects.toBeInstanceOf(X.ActiveRunError);
    await X.cancelRun(a.id);
    expect((await newRun()).id).not.toBe(a.id);
  });
});

describe("прогон продолжается с курсора", () => {
  const ticking = () => { let n = 0; return () => (n += 1000); };

  it("отрезки по времени: курсор в базе, новый клиент продолжает; итог как за один заход; страницы по одной записи", async () => {
    const portal = createPortal({ chats: true, pageSize: 1 });
    const run = await newRun();
    const first = await X.runBitrixExport(run.id, { rest: fastRest(portal), now: ticking(), budgetMs: 2500 });
    expect(first.more).toBe(true);
    const [mid] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(mid.status).toBe("running");
    expect(mid.cursor.step ?? 0).toBeGreaterThanOrEqual(0);
    expect(Object.keys(mid.counts).length).toBeGreaterThan(0);
    expect(mid.heartbeatAt).toBeTruthy();
    const before = batches().length;
    // «воркер перезапущен»: новый клиент, новое состояние в памяти, продолжаем с базы
    let guard = 0, r = first;
    while (r.more && guard++ < 300) r = await X.runBitrixExport(run.id, { rest: fastRest(portal), now: ticking(), budgetMs: 2500 });
    expect(r.status).toBe("done");
    expect(batches().length).toBeGreaterThan(before);
    const a = await snapshot();
    expect(a.deals).toBe(4);
    expect(a.contacts).toBeGreaterThanOrEqual(2);
    // каждая сделка пришла ровно один раз (страница не повторялась после продолжения)
    expect(byKind("deals").map((d) => d.ID)).toEqual(["101", "102"]);
    expect(byKind("contacts").map((d) => d.ID)).toEqual(["12", "13", "14"]);
    // тот же итог, что за один заход
    await seed();
    await runAll((await newRun()).id, { rest: fastRest(createPortal({ chats: true })) });
    expect(await snapshot()).toEqual(a);
  });

  it("лимит Битрикса не снялся: прогон встаёт с паузой, ничего не теряет и продолжается", async () => {
    const portal = createPortal();
    portal.script.set("crm.deal.list", (n) => (n <= 4 ? Response.json({ error: "QUERY_LIMIT_EXCEEDED" }, { status: 503 }) : null));
    const run = await newRun();
    const r1 = await X.runBitrixExport(run.id, { rest: fastRest(portal, { maxLimitRetries: 2 }) });
    expect(r1).toMatchObject({ more: true, status: "running", delayMs: 60_000 });
    const [mid] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(mid.cursor.fails).toBe(1);
    expect(await count("contacts")).toBe(3);
    expect(await count("external_refs", "system = 'bitrix' and kind = 'deal'")).toBe(0);
    const r2 = await runAll(run.id, { rest: fastRest(portal, { maxLimitRetries: 2 }) });
    expect(r2.status).toBe("done");
    expect(await count("deals")).toBe(4);
    const [end] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(end.cursor.fails).toBe(0);
  });

  it("Битрикс не отвечает несколько раз подряд — прогон останавливается с понятной причиной", async () => {
    const portal = createPortal();
    portal.script.set("user.get", () => Response.json({ error: "QUERY_LIMIT_EXCEEDED" }, { status: 503 }));
    const run = await newRun();
    let r = await X.runBitrixExport(run.id, { rest: fastRest(portal, { maxLimitRetries: 1 }) }), n = 0;
    while (r.more && n++ < 10) r = await X.runBitrixExport(run.id, { rest: fastRest(portal, { maxLimitRetries: 1 }) });
    expect(r.status).toBe("failed");
    const [row] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(row.errors.at(-1)).toMatchObject({ kind: "run", code: "unavailable" });
  });

  it("отмена: идущий прогон останавливается после страницы, ждущий отменяется сразу", async () => {
    const waiting = await newRun();
    expect((await X.cancelRun(waiting.id))!.status).toBe("cancelled");
    const run = await newRun();
    const portal = createPortal({ pageSize: 1 });
    expect((await X.runBitrixExport(run.id, { rest: fastRest(portal), now: ticking(), budgetMs: 2500 })).more).toBe(true);
    expect((await X.cancelRun(run.id))!.cancelRequested).toBe(true);
    const r = await X.runBitrixExport(run.id, { rest: fastRest(portal) });
    expect(r).toMatchObject({ more: false, status: "cancelled" });
    expect((await X.latestRun())!.status).toBe("cancelled");
    // дальше этот прогон не идёт
    expect((await X.runBitrixExport(run.id, { rest: fastRest(portal) })).status).toBe("cancelled");
  });

  it("вебхук отклонён — прогон падает с причиной; нет прав на открытые линии — вид пропущен, остальное выгружено", async () => {
    const bad = createPortal();
    bad.script.set("user.get", () => Response.json({ error: "INVALID_CREDENTIALS" }, { status: 401 }));
    const r1 = await newRun();
    expect((await runAll(r1.id, { rest: fastRest(bad) })).status).toBe("failed");
    const [row] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, r1.id));
    expect(row.errors.at(-1)!.kind).toBe("run");
    expect(JSON.stringify(row.errors)).not.toContain(KEY);

    const noOl = createPortal({ chats: true });
    noOl.script.set("imopenlines.v2.Session.list", () => Response.json({ error: "INSUFFICIENT_SCOPE" }, { status: 403 }));
    const r2 = await newRun();
    expect((await runAll(r2.id, { rest: fastRest(noOl) })).status).toBe("done");
    const [row2] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, r2.id));
    expect(Object.keys(row2.stepErrors)).toEqual(["olChats"]);
    expect(row2.stepErrors.olChats).toMatch(/открытые линии/);
    expect(await count("deals")).toBe(4);
  });

  it("встал: прогон без сердцебиения больше двух минут считается остановившимся", async () => {
    const run = await newRun();
    await db().update(S().bitrixExportRuns).set({ status: "running", heartbeatAt: new Date(Date.now() - 5 * 60_000) }).where(eq(S().bitrixExportRuns.id, run.id));
    const [row] = await db().select().from(S().bitrixExportRuns);
    expect(X.isStale(row)).toBe(true);
    expect(X.isStale({ ...row, heartbeatAt: new Date() })).toBe(false);
    expect(X.runView(row).stale).toBe(true);
  });
});

describe("файлы", () => {
  it("файл поля сделки и вложение дела с диска ложатся в «Файлы»; повторная выгрузка их не качает", async () => {
    const portal = createPortal({ files: true });
    const run = await newRun({ withFiles: true });
    await runAll(run.id, { rest: fastRest(portal) });
    const [row] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(row.counts.files).toMatchObject({ received: 2, saved: 2, failed: 0 });
    expect(await count("attachments")).toBe(2);
    expect(await count("external_refs", "system = 'bitrix' and kind = 'file'")).toBe(2);
    const gets = () => portal.calls.filter((c) => c.via === "get").length;
    const g1 = gets();
    expect(g1).toBe(2);
    const run2 = await newRun({ withFiles: true });
    await runAll(run2.id, { rest: fastRest(portal) });
    expect(gets()).toBe(g1);
    expect(await count("attachments")).toBe(2);
    const [r2] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run2.id));
    expect(r2.counts.files).toMatchObject({ received: 2, saved: 0, skipped: 2, failed: 0 });
  });
  it("без файлов (галочка снята) ничего не скачивается; файл, который Битрикс отдаёт только в сессии, считается ошибкой, а не роняет прогон", async () => {
    const p1 = createPortal({ files: true });
    await runAll((await newRun({ withFiles: false })).id, { rest: fastRest(p1) });
    expect(p1.calls.filter((c) => c.via === "get")).toHaveLength(0);
    expect(await count("attachments")).toBe(0);
    await seed();
    const p2 = createPortal();
    const orig = p2.fetch;
    const html = (async (u: string, i?: RequestInit) => (!i?.method || i.method === "GET" ? new Response("<html>login</html>", { headers: { "content-type": "text/html" } }) : orig(u, i))) as unknown as typeof fetch;
    const run = await newRun({ withFiles: true });
    expect((await runAll(run.id, { rest: new REST.BitrixRest({ base: HOOK, fetch: html, sleep: async () => {} }) })).status).toBe("done");
    const [row] = await db().select().from(S().bitrixExportRuns).where(eq(S().bitrixExportRuns.id, run.id));
    expect(row.counts.files).toMatchObject({ failed: 1 });
    expect(row.errors.find((e) => e.kind === "files")).toMatchObject({ id: "501", code: "needs_session" });
  });
});

describe("вебхук: ключ только шифротекстом", () => {
  const post = async (path: "webhook" | "export" | "plan" | "checklist", body: unknown, method = "POST") => {
    return ROUTES[path][method](new Request(`http://x/api/import/bitrix/${path}`, { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
  };
  const get = async (path: "webhook" | "export") => ROUTES[path].GET(new Request("http://x"));

  it("подключение проверяется, ключ шифруется, в ответах, журналах и аудите его нет", async () => {
    const portal = createPortal({ chats: true });
    vi.stubGlobal("fetch", portal.fetch);
    const logs: string[] = [];
    for (const m of ["log", "error", "warn", "info", "debug"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ")); });
    const net = { sleep: async () => {}, minIntervalMs: 0 };
    void net;
    const res = await post("webhook", { action: "connect", url: HOOK });
    expect(res.status).toBe(201);
    const text = await res.text();
    expect(text).not.toContain(KEY);
    const view = JSON.parse(text).view;
    expect(view).toMatchObject({ connected: true, host: "homestory.bitrix24.ru", masked: "homestory.bitrix24.ru/rest/12/••••1234", missing: [] });
    expect(view.scopes).toEqual(expect.arrayContaining(["crm", "imopenlines", "disk"]));
    // в базе — шифротекст
    const [cred] = await db().select().from(S().integrationCredentials);
    expect(cred).toMatchObject({ provider: "bitrix", status: "active", authMode: "webhook_url", health: "ok" });
    expect(cred.secretCipher).toBeTruthy();
    expect(JSON.stringify(cred)).not.toContain(KEY);
    const { decrypt } = await import("@/lib/crypto");
    expect(decrypt(cred.secretCipher!)).toBe(HOOK);
    // GET: только маска
    const g = await (await get("webhook")).text();
    expect(g).not.toContain(KEY);
    expect(JSON.parse(g)).toMatchObject({ connected: true, masked: "homestory.bitrix24.ru/rest/12/••••1234" });
    // проверка
    const chk = await (await post("webhook", { action: "check" })).json();
    expect(chk.ok).toBe(true);
    // аудит и журналы
    expect(JSON.stringify(await db().select().from(S().auditLog))).not.toContain(KEY);
    // выгрузка через сохранённый вебхук: ключ расшифровывается в памяти, прогон идёт
    const run = await newRun();
    expect((await runAll(run.id, { net })).status).toBe("done");
    expect(await count("deals")).toBe(4);
    const state = JSON.stringify([await (await get("export")).json(), await MIG.migrationState()]);
    expect(state).not.toContain(KEY);
    expect(JSON.stringify((await X.latestRun())!)).not.toContain(KEY);
    expect(logs.join("\n")).not.toContain(KEY);
    expect(logs.join("\n")).not.toContain("rest/12");
    // отключить: шифротекст удалён
    expect((await (await post("webhook", { action: "disconnect" })).json()).revoked).toBe(1);
    const [off] = await db().select().from(S().integrationCredentials);
    expect(off).toMatchObject({ status: "revoked", secretCipher: null });
    expect((await (await get("webhook")).json()).connected).toBe(false);
  });

  it("неверный адрес и отклонённый вебхук: понятная ошибка без ключа, ничего не сохранено", async () => {
    const portal = createPortal();
    portal.script.set("profile", () => Response.json({ error: "INVALID_CREDENTIALS", error_description: `no ${HOOK}` }, { status: 401 }));
    vi.stubGlobal("fetch", portal.fetch);
    const a = await post("webhook", { action: "connect", url: "https://evil.example.com/rest/1/abcdefgh1234/" });
    expect(a.status).toBe(400);
    const b = await post("webhook", { action: "connect", url: HOOK });
    expect(b.status).toBe(400);
    const t = await b.text();
    expect(t).not.toContain(KEY);
    expect(JSON.parse(t).error).toMatch(/не принял/);
    expect(await count("integration_credentials")).toBe(0);
    expect(portal.methods().every((m) => REST.isAllowedMethod(m))).toBe(true);
  });

  it("маршруты — только владельцу", async () => {
    box.s = manager();
    for (const [path, body, method] of [["webhook", { action: "check" }, "POST"], ["export", { action: "peek", since: "2026-12-11" }, "POST"], ["plan", MIG_PLAN(), "PUT"], ["checklist", { id: "backup", done: true }, "PUT"]] as const) {
      const r = await post(path, body, method);
      expect(r.status, path).toBe(403);
    }
    expect((await get("webhook")).status).toBe(403);
    expect((await get("export")).status).toBe(403);
    box.s = null;
    expect((await get("webhook")).status).toBe(401);
  });

  it("запуск: без вебхука 409, с вебхуком — прогон в очереди, второй запуск 409, отмена, «что нового»", async () => {
    const portal = createPortal();
    vi.stubGlobal("fetch", portal.fetch);
    expect((await post("export", { action: "start", mode: "full" })).status).toBe(409);
    await post("webhook", { action: "connect", url: HOOK });
    expect((await post("export", { action: "start", mode: "delta" })).status).toBe(400);
    expect((await post("export", { action: "start", mode: "delta", since: "2026-12-11" })).status).toBe(202);
    expect(enqueue).toHaveBeenCalledWith("bitrixExport", expect.objectContaining({ runId: expect.any(String) }), expect.anything());
    const dup = await post("export", { action: "start", mode: "full" });
    expect(dup.status).toBe(409);
    const g = await (await get("export")).json();
    expect(g.run).toMatchObject({ mode: "delta", sinceDay: "2026-12-11", status: "queued", stale: false });
    expect((await post("export", { action: "resume", runId: g.run.id })).status).toBe(409);
    const c = await (await post("export", { action: "cancel", runId: g.run.id })).json();
    expect(c.run.status).toBe("cancelled");
    const peek = await (await post("export", { action: "peek", since: "2024-03-01" })).json();
    expect(peek).toEqual({ contacts: 3, deals: 2 });
    expect(portal.calls.filter((x) => x.method === "crm.contact.list" && (x.params.filter as Record<string, unknown>)[">=DATE_CREATE"] === "2024-03-01T00:00:00")).toHaveLength(1);
    // встал → продолжить
    await db().update(S().bitrixExportRuns).set({ status: "running", heartbeatAt: new Date(Date.now() - 600_000), cancelRequested: false }).where(eq(S().bitrixExportRuns.id, g.run.id));
    expect((await post("export", { action: "resume", runId: g.run.id })).status).toBe(202);
  });
});

function MIG_PLAN() { return { startDay: "2026-12-11", whatsappDay: "2026-12-22", finalDay: "2026-12-23", offDay: "2026-12-24" }; }

describe("план, день N/14, чек-лист, страница", () => {
  it("«день N из M» только пока переезд идёт", () => {
    const plan = MIG_PLAN();
    expect(MIG.migrationDay(plan, "2026-12-10")).toBeNull();
    expect(MIG.migrationDay(plan, "2026-12-11")).toEqual({ day: 1, total: 14 });
    expect(MIG.migrationDay(plan, "2026-12-16")).toEqual({ day: 6, total: 14 });
    expect(MIG.migrationDay(plan, "2026-12-24")).toEqual({ day: 14, total: 14 });
    expect(MIG.migrationDay(plan, "2026-12-25")).toBeNull();
  });
  it("состояние шагов по датам и фактам", () => {
    const f = { firstRun: "done" as const, finalRunDone: false, mailReady: true, metaReady: false, checklistDone: false };
    const st = (today: string, o = {}) => Object.fromEntries(MIG.planSteps(MIG_PLAN(), today, { ...f, ...o }).map((s) => [s.id, s.status]));
    expect(st("2026-12-16")).toEqual({ firstExport: "done", mail: "done", meta: "wait", parallel: "now", whatsapp: "next", finalExport: "next", off: "next" });
    expect(st("2026-12-22").whatsapp).toBe("now");
    expect(st("2026-12-22", { checklistDone: true }).whatsapp).toBe("done");
    expect(st("2026-12-23", { finalRunDone: true }).finalExport).toBe("done");
    expect(st("2026-12-25").off).toBe("done");
    expect(st("2026-12-01", { firstRun: "none" }).firstExport).toBe("next");
  });
  it("правка дат: порядок обязателен, даты хранятся в настройках; чек-лист хранит кто и когда", async () => {
    const post = async (path: string, body: unknown, method: string) => ROUTES[path][method](new Request("http://x", { method, body: JSON.stringify(body), headers: { "content-type": "application/json" } }));
    expect((await post("plan", { ...MIG_PLAN(), whatsappDay: "2026-12-30" }, "PUT")).status).toBe(400);
    expect((await post("plan", { ...MIG_PLAN(), startDay: "2026-02-31" }, "PUT")).status).toBe(400);
    const ok = await post("plan", { startDay: "2026-12-12", whatsappDay: "2026-12-21", finalDay: "2026-12-22", offDay: "2026-12-26" }, "PUT");
    expect(ok.status).toBe(200);
    expect((await MIG.migrationState()).plan.offDay).toBe("2026-12-26");
    expect((await post("checklist", { id: "nope", done: true }, "PUT")).status).toBe(400);
    expect((await post("checklist", { id: "unlink", done: true }, "PUT")).status).toBe(200);
    const st = await MIG.migrationState(new Date("2026-12-21T10:00:00Z"));
    const item = st.checklist.find((c) => c.id === "unlink")!;
    expect(item).toMatchObject({ by: ownerId, byName: "Глеб" });
    expect(item.at).toBeTruthy();
    expect(st.checklist.find((c) => c.id === "backup")!.at).toBeNull();
    await post("checklist", { id: "unlink", done: false }, "PUT");
    expect((await MIG.migrationState()).checklist.find((c) => c.id === "unlink")!.at).toBeNull();
  });
  it("«Перенесено из Битрикса» считается по external_refs", async () => {
    await runAll((await newRun()).id, { rest: fastRest(createPortal({ chats: true })) });
    const m = await MIG.movedCounts();
    expect(m).toMatchObject({ contacts: 3, companies: 1, deals: 5, chats: 2 });
    expect(m.notes).toBeGreaterThanOrEqual(5);
    expect(m.stages).toBeGreaterThan(5);
  });
  it("«Последняя выгрузка чатов» ставит система, когда прогон с чатами закончен в день WhatsApp или позже", async () => {
    await MIG.savePlan(MIG_PLAN());
    await runAll((await newRun()).id, { rest: fastRest(createPortal({ chats: true })) });
    const before = await MIG.migrationState(new Date("2026-12-22T09:00:00Z"));
    const item = before.checklist.find((c) => c.id === "lastExport")!;
    expect(item.at).toBeNull(); // прогон сегодняшний (тестовый), а день WhatsApp в декабре 2026
    await db().update(S().bitrixExportRuns).set({ finishedAt: new Date("2026-12-22T05:00:00Z") });
    const after = await MIG.migrationState(new Date("2026-12-22T09:00:00Z"));
    expect(after.checklist.find((c) => c.id === "lastExport")).toMatchObject({ auto: true, by: "system" });
    expect(after.steps.find((s) => s.id === "firstExport")!.status).toBe("done");
  });
  it("страница: владельцу — план, таблица «что куда», счётчики, чек-лист; менеджеру — «только для владельца»; ключа на странице нет", async () => {
    const portal = createPortal();
    vi.stubGlobal("fetch", portal.fetch);
    const hook = await import("@/lib/import/bitrix/webhook");
    await hook.connectWebhook(HOOK, { kind: "user", id: ownerId });
    await runAll((await newRun()).id, { rest: fastRest(createPortal({ chats: true })) });
    const { default: Page } = await import("@/app/(app)/settings/migration/page");
    const html = renderToStaticMarkup(await Page());
    for (const want of ["Переезд из Битрикса", "План на 2 недели", "Первая выгрузка из Битрикса", "Битрикс24. Виртуальный WhatsApp", "Instagram Direct", "Facebook: Сообщения", "Форма на сайт", "Виджет на сайт", "Онлайн-чат",
      "Перенесено из Битрикса", "Чек-лист дня WhatsApp", "Бэкап чатов на телефонах", "Если что-то пошло не так", "Что нужно от владельца", "Войти через Meta", "Выгрузить всё", "Выгрузить изменения с", "homestory.bitrix24.ru/rest/12/••••1234"]) {
      expect(html, want).toContain(want);
    }
    expect(html).not.toContain(KEY);
    box.s = manager();
    const denied = renderToStaticMarkup(await Page());
    expect(denied).toContain("только для владельца");
    expect(denied).not.toContain("План на 2 недели");
    box.s = null;
    expect(renderToStaticMarkup(await Page())).toContain("только для владельца");
  });
});
