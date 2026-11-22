/**
 * 0029 Polar ← Altegio: connection without env (the password is never stored or logged), the full import (idempotent, merges contacts by phone,
 * links money to visits and memberships, continues from its cursor), the shared limit queue (200/min, 5/s, retries on 429/5xx) and the
 * privacy rules (nothing goes out; Polar comments never reach the AI). Altegio is a fake router in the format of API v1.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { useTestEnv, resetDb } from "./setup-db";
import { fixture } from "./ai-setup";

useTestEnv();
delete process.env.ALTEGIO_PARTNER_TOKEN; delete process.env.ALTEGIO_USER_TOKEN; delete process.env.ALTEGIO_COMPANY_ID;
const enqueue = vi.fn(async () => "job");
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: (...a: unknown[]) => enqueue(...(a as [])), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/altegio/client");
let creds: typeof import("@/lib/altegio/creds");
let imp: typeof import("@/lib/altegio/import");
let settings: typeof import("@/lib/settings");
let envm: typeof import("@/lib/env");
const D = () => dbm.db();
const S = () => dbm.schema;
const owner = { kind: "user" as const, id: null as unknown as string };

const PASSWORD = "Ultra-Secret-Pa55word!";
const PARTNER = "partner-token-0123456789abcdef";
const USER = "user-token-fedcba9876543210";

// ------------------------------------------------------------------ fake Altegio (API v1 envelopes)

const ok = (data: unknown, meta: unknown = []) => new Response(JSON.stringify({ success: true, data, meta }), { status: 200, headers: { "content-type": "application/json" } });
const FIX = {
  location: { id: 1359921, title: "Polar Recovery Club", main_group_id: 555, timezone_name: "Europe/Riga" },
  accounts: [{ id: 11, title: "Касса", type: 0, comment: "" }, { id: 12, title: "Терминал", type: 1, comment: "" }],
  methods: { payment_methods: [{ id: 1, slug: "card", name: "Карта", default_account_id: 12 }] },
  expenses: [{ id: 1, title: "Оказание услуг" }, { id: 5, title: "Аренда" }],
  categories: [{ id: 100, title: "Ванны", weight: 1 }],
  resources: [{ id: 7, title: "Купели", instances: [71, 72, 73, 74].map((id, i) => ({ id, title: `Ванна ${i + 1}`, resource_id: 7 })) }],
  services: [{ id: 501, title: "Ледяная ванна", category_id: 100, price_min: 25, price_max: 25, duration: 3600, active: 1 }],
  staff: [{ id: 31, name: "Marta", specialization: "admin", position: { id: 1, title: "Администратор" }, fired: 0, hidden: 0, status: 0 }],
  mtypes: [{ id: 900, title: "10 сеансов", cost: 200, united_balance_services_count: 10, period: 3, period_unit_id: 3 }],
  gtypes: [{ id: 950, title: "Сертификат 50", balance: 50 }],
  products: [{ good_id: 600, title: "Полотенце", category: "Товары", cost: 15, unit_short_title: "шт" }],
  clients: [
    { id: 1001, name: "Anna", phone: "29123456", email: "anna@x.lv", birth_date: "1990-05-01", gender_id: 2, categories: [{ id: 1, title: "VIP" }], discount: 10, comment: "Болит спина, давление", balance: 20, spent: 300, visits: 5 },
    { id: 1002, name: "Jānis", phone: "+37120000002", spent: 0, visits: 0, balance: 0 },
  ],
  stats: [{ id: 1001, first_visit_date: "2026-06-02 10:00:00", last_visit_date: "2026-11-10 10:00:00", sold_amount: 300, visits_count: 5 }, { id: 1002, sold_amount: 0, visits_count: 0 }],
  records: [
    { id: 7001, datetime: "2026-11-10T10:00:00+02:00", create_date: "2026-11-01T09:00:00+02:00", last_change_date: "2026-11-10T11:00:00+02:00", attendance: 1, visit_id: 8001,
      services: [{ id: 501, title: "Ледяная ванна", cost: 25, cost_to_pay: 25, amount: 1, discount: 0 }], staff: { name: "Marta" }, client: { id: 1001, name: "Anna", phone: "29123456", success_visits_count: 5 },
      resource_instance_ids: [72], comment: "давление высокое" },
    { id: 7002, datetime: "2026-12-05T12:00:00+02:00", create_date: "2026-11-20T09:00:00+02:00", attendance: 0, services: [{ id: 501, title: "Ледяная ванна", cost: 25 }], client: { id: 1002, name: "Jānis", phone: "+37120000002", success_visits_count: 0 } },
  ],
  loyalty: {
    abonements: [{ id: 3001, number: "A-1", is_united_balance: true, united_balance_services_count: 7, expiration_date: "2027-02-01", goods_transaction_id: 4001, status: { id: 1, slug: "active", title: "Активен" }, type: { id: 900, title: "10 сеансов", cost: 200 }, created_date: "2026-10-01 12:00:00" }],
    certificates: [{ id: 3501, number: "C-77", balance: 30, default_balance: 50, type: { id: 950, title: "Сертификат 50" }, status: { id: 1, slug: "active", title: "Активен" }, expiration_date: "2027-06-01", goods_transaction_id: 4002 }],
  },
  history: [{ date: "2026-11-10 10:00:00", operation_type: { slug: "visit", title: "Списание" } }],
  tx: [
    { id: 9001, document_id: 6001, date: "2026-11-10 10:30:00", amount: 25, expense: { id: 1, title: "Оказание услуг" }, account: { id: 12, title: "Терминал" }, client: { id: 1001, name: "Anna", phone: "29123456" }, master: [], supplier: [], record_id: 7001, visit_id: 8001, sold_item_id: 0, sold_item_type: "service" },
    { id: 9002, document_id: 6002, date: "2026-10-01 12:00:00", amount: 200, expense: { id: 1, title: "Продажа абонементов" }, account: { id: 11, title: "Касса" }, client: { id: 1001, name: "Anna", phone: "29123456" }, master: [], supplier: [], record_id: 0, sold_item_id: 4001, sold_item_type: "goods_transaction" },
    { id: 9003, document_id: 6003, date: "2026-11-01 09:00:00", amount: -500, expense: { id: 5, title: "Аренда" }, account: { id: 12, title: "Терминал" }, client: [], master: [], supplier: { id: 1, title: "SIA Telpa" }, record_id: 0, sold_item_id: 0, sold_item_type: null },
    { id: 9004, document_id: 6004, date: "2026-11-11 12:00:00", amount: 15, expense: { id: 2, title: "Продажа товаров" }, account: { id: 11, title: "Касса" }, client: [], master: { id: 31, title: "Marta" }, supplier: [], record_id: 0, sold_item_id: 4100, sold_item_type: "goods_transaction" },
  ],
  goods: [{ id: 1, document_id: 6004, type_id: 1, type: "Продажа товаров", good: { id: 600, title: "Полотенце" }, amount: -1, cost: 15, master: { id: 31, title: "Marta" }, client: [] }],
};

type Call = { method: string; path: string; query: URLSearchParams; body: string | null; auth: string | null };
let calls: Call[] = [];
let failTransactions = false;
let authCalls: string[] = [];

function router(url: string, init?: RequestInit): Response {
  const u = new URL(url);
  const path = u.pathname.replace(/^\/api\/v1/, "");
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? init.body : null;
  calls.push({ method, path, query: u.searchParams, body, auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null });
  const page = Number(u.searchParams.get("page") ?? 1);
  if (path === "/auth") {
    authCalls.push(body ?? "");
    const b = JSON.parse(body ?? "{}") as { login?: string; password?: string };
    return b.password === PASSWORD ? new Response(JSON.stringify({ success: true, data: { id: 1, user_token: USER, name: "Gleb" }, meta: [] }), { status: 201 })
      : new Response(JSON.stringify({ success: false, data: null, meta: { message: "Authentication needed." } }), { status: 401 });
  }
  if (path === "/locations/1359921") return ok(FIX.location);
  if (path === "/accounts/1359921") return ok(FIX.accounts);
  if (path === "/locations/1359921/payment_methods") return ok(FIX.methods);
  if (path === "/references/expenses/1359921") return ok(FIX.expenses);
  if (path === "/service_categories/1359921") return ok(FIX.categories);
  if (path === "/resources/1359921") return ok(FIX.resources, { count: 1 });
  if (path === "/services/1359921") return ok(FIX.services);
  if (path === "/locations/1359921/team_members") return ok(FIX.staff);
  if (path === "/locations/1359921/loyalty/membership_types/search") return ok(FIX.mtypes);
  if (path === "/locations/1359921/loyalty/gift_card_types/search") return ok(FIX.gtypes);
  if (path === "/locations/1359921/products") return ok(FIX.products);
  if (path === "/clients/1359921") return ok(page === 1 ? FIX.clients : [], { page, total_count: FIX.clients.length });
  if (path === "/locations/1359921/clients/search") return ok(JSON.parse(body ?? "{}").page === 1 ? FIX.stats : [], { total_count: 2 });
  if (path === "/records/1359921") return ok(page === 1 ? FIX.records : []);
  if (path === "/locations/1359921/client/1001/loyalty") return ok(FIX.loyalty);
  if (/^\/locations\/1359921\/client\/\d+\/loyalty$/.test(path)) return ok({ abonements: [], certificates: [] });
  if (path === "/locations/1359921/client/1001/loyalty/memberships/3001/history") return ok(FIX.history, { count: 1 });
  if (path === "/transactions/1359921") return failTransactions ? new Response("{}", { status: 503 }) : ok(page === 1 ? FIX.tx : []);
  if (path === "/storages/transactions/1359921") return ok(page === 1 ? FIX.goods : []);
  return new Response(JSON.stringify({ success: false, data: null, meta: {} }), { status: 404 });
}

let vnow = Date.parse("2026-11-22T10:00:00Z");
const globalFetch = vi.fn(async () => new Response("{}"));

beforeAll(async () => {
  dbm = await import("@/lib/db");
  client = await import("@/lib/altegio/client");
  creds = await import("@/lib/altegio/creds");
  imp = await import("@/lib/altegio/import");
  settings = await import("@/lib/settings");
  envm = await import("@/lib/env");
  await import("@/lib/ai");
});
afterAll(async () => { client.setAltegioFetch(null); client.setAltegioClock(null); vi.unstubAllGlobals(); await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  envm.resetEnvCache(); settings.clearSettingsCache();
  calls = []; authCalls = []; failTransactions = false; enqueue.mockClear(); globalFetch.mockClear();
  client.limiter.reset();
  client.setAltegioFetch(async (url, init) => router(url, init));
  client.setAltegioClock({ now: () => vnow, sleep: async (ms) => { vnow += ms; } });
  vi.stubGlobal("fetch", globalFetch);
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning();
  owner.id = u.id;
});

/** Every row of every table of the app, as text. */
async function wholeDatabaseText(): Promise<string> {
  const tables = (await D().execute(sql`select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'`)) as unknown as { table_name: string }[];
  let out = "";
  for (const t of tables) {
    const rows = (await D().execute(sql.raw(`select t::text as x from "${t.table_name}" t`))) as unknown as { x: string }[];
    out += rows.map((r) => r.x).join("\n");
  }
  return out;
}

async function connect() {
  return creds.connectAltegio({ partnerToken: PARTNER, companyId: "1359921", login: "+37129999999", password: PASSWORD, actor: owner });
}

async function importAll() {
  const run = await imp.resumeOrCreateFull(owner.id);
  let r = await imp.runImport(run.id);
  while (r.more) r = await imp.runImport(run.id);
  return { run, r };
}

// ------------------------------------------------------------------ 1. connection

describe("подключение Altegio без env", () => {
  it("логин + пароль → ключ пользователя; пароль нигде не сохраняется и не попадает в журнал", async () => {
    const logs: string[] = [];
    const spies = (["log", "error", "warn", "info", "debug"] as const).map((k) => vi.spyOn(console, k).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }));
    const r = await connect();
    expect(r.locationTitle).toBe("Polar Recovery Club");
    expect(JSON.parse(authCalls[0])).toEqual({ login: "+37129999999", password: PASSWORD });
    const c = await creds.altegioCreds();
    expect(c).toMatchObject({ source: "db", partnerToken: PARTNER, userToken: USER, companyId: "1359921", chainId: "555" });
    // a wrong password: the error words do not carry it either
    await expect(creds.connectAltegio({ partnerToken: PARTNER, login: "x@y.lv", password: "wrong-" + PASSWORD, actor: owner })).rejects.toThrow(/логин или пароль/);
    for (const s of spies) s.mockRestore();
    const all = await wholeDatabaseText();
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain("Pa55word");
    expect(all).not.toContain(USER); // stored only encrypted
    expect(all).not.toContain("+37129999999"); // the login is not kept either
    expect(logs.join("\n")).not.toContain("Pa55word");
    const [row] = await D().select().from(S().integrationCredentials).where(eq(S().integrationCredentials.provider, "altegio"));
    expect(row.meta).toMatchObject({ companyId: "1359921" });
    expect(JSON.stringify(row.meta)).not.toMatch(/password|login|token/i);
  });

  it("«Проверить» ходит в карточку филиала; «Отключить» стирает ключи, остаётся запасной env", async () => {
    await connect();
    calls = [];
    expect(await creds.checkAltegio()).toMatchObject({ ok: true });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["GET /locations/1359921"]);
    expect(calls[0].auth).toBe(`Bearer ${PARTNER}, User ${USER}`);
    expect(await creds.disconnectAltegio(owner)).toBe(1);
    expect(await creds.altegioCreds()).toBeNull();
    process.env.ALTEGIO_PARTNER_TOKEN = "env-partner-123456"; process.env.ALTEGIO_COMPANY_ID = "1359921"; envm.resetEnvCache();
    try { expect(await creds.altegioCreds()).toMatchObject({ source: "env", partnerToken: "env-partner-123456" }); }
    finally { delete process.env.ALTEGIO_PARTNER_TOKEN; delete process.env.ALTEGIO_COMPANY_ID; envm.resetEnvCache(); }
  });

  it("код не читает ALTEGIO_* напрямую, кроме altegioCreds (и ключа вебхука)", async () => {
    const { readFileSync, readdirSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : []; });
    const bad = walk(join(process.cwd(), "src")).filter((f) => !/src\/lib\/(env|altegio\/creds)\.ts$/.test(f))
      .filter((f) => /ALTEGIO_(PARTNER_TOKEN|USER_TOKEN|COMPANY_ID)/.test(readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "").replace(/lint-copy-off[\s\S]*?lint-copy-on/g, "")))
      .filter((f) => !f.endsWith("settings/page.tsx")); // the «Для настройщика» hint names the variables
    expect(bad).toEqual([]);
  });
});

// ------------------------------------------------------------------ 2. import

describe("импорт «Загрузить всё из Altegio»", () => {
  beforeEach(async () => { await connect(); });

  it("переносит всё, клиент склеен с существующим контактом по телефону E.164, деньги связаны с визитом и абонементом", async () => {
    const [existing] = await D().insert(S().contacts).values({ name: "Анна (HomeStory)", phone: "+37129123456", businesses: ["homestory"] }).returning();
    const { r } = await importAll();
    expect(r.status).toBe("done");

    const contacts = await D().select().from(S().contacts);
    const anna = contacts.find((c) => c.id === existing.id)!;
    expect(anna.altegioClientId).toBe("1001");
    expect(anna.businesses).toEqual(["homestory", "polar"]);
    expect(anna.birthday).toBe("1990-05-01");
    expect(contacts.find((c) => c.altegioClientId === "1002")?.phone).toBe("+37120000002");
    expect(contacts.filter((c) => c.tags.includes("altegio_walk_in"))).toHaveLength(1);
    expect(contacts).toHaveLength(3);

    const [card] = await D().select().from(S().polarClientCards).where(eq(S().polarClientCards.altegioClientId, "1001"));
    expect(card).toMatchObject({ contactId: existing.id, gender: "female", categories: ["VIP"], discountPercent: "10.00", balance: "20.00", soldAmount: "300.00", visitsCount: 5 });
    expect(card.altegioComment).toContain("спина");
    expect(card.firstVisitAt?.toISOString()).toBe("2026-06-02T07:00:00.000Z");

    const [b] = await D().select().from(S().bookings).where(eq(S().bookings.id, "7001"));
    expect(b).toMatchObject({ contactId: existing.id, status: "attended", resourceKey: "alt_72", altegioVisitId: "8001", altegioComment: "давление высокое", amount: "25.00" });
    expect(b.raw).toMatchObject({ historic: true });
    expect(JSON.stringify(b.raw)).not.toContain("давление");
    expect(b.altegioServices).toEqual([{ id: 501, title: "Ледяная ванна", cost: 25, amount: 1, discount: 0 }]);

    const res = await settings.getSetting("polar.resources");
    expect(res.map((x) => x.key)).toEqual(["cold", "sauna", "breath", "alt_71", "alt_72", "alt_73", "alt_74"]);
    expect((await settings.getSetting("polar.services")).find((x) => x.key === "alt_501")).toMatchObject({ name: "Ледяная ванна", durationMin: 60, price: 25 });
    expect((await settings.getSetting("polar.passTypes")).find((x) => x.key === "alt_900")).toMatchObject({ sessions: 10, validDays: 90, price: 200 });
    const items = await D().select().from(S().priceItems);
    expect(items.map((i) => [i.altegioServiceId ?? i.altegioGoodId, i.name, i.price, i.durationMin])).toEqual(expect.arrayContaining([["501", "Ледяная ванна", "25.00", 60], ["600", "Полотенце", "15.00", null]]));
    expect(await D().select().from(S().polarStaff)).toMatchObject([{ altegioStaffId: "31", name: "Marta", position: "Администратор", active: true }]);
    expect((await D().select().from(S().polarDirectory)).map((d) => d.kind)).toEqual(expect.arrayContaining(["location", "account", "payment_method", "service_category", "resource", "membership_type", "gift_card_type", "expense_item"]));

    const [pass] = await D().select().from(S().passes);
    expect(pass).toMatchObject({ contactId: existing.id, title: "10 сеансов", sessionsTotal: 10, sessionsLeft: 7, validUntil: "2027-02-01", status: "active", goodsTransactionId: "4001", number: "A-1" });
    expect(pass.history).toEqual([{ date: "2026-11-10 10:00:00", slug: "visit", title: "Списание" }]);
    const { getPassView } = await import("@/lib/crm/passes");
    expect(await getPassView(pass.id)).toMatchObject({ total: 10, remaining: 7, attended: 3 });
    expect(await D().select().from(S().certificates)).toMatchObject([{ contactId: existing.id, number: "C-77", nominal: "50.00", balance: "30.00", validUntil: "2027-06-01", status: "active" }]);

    const pays = await D().select().from(S().payments);
    const byKey = Object.fromEntries(pays.map((p) => [p.clientKey, p]));
    expect(pays).toHaveLength(3);
    expect(byKey["altegio:tx:9001"]).toMatchObject({ business: "polar", contactId: existing.id, bookingId: "7001", amount: "25.00", method: "card", kind: "payment", source: "altegio" });
    expect(byKey["altegio:tx:9002"]).toMatchObject({ passId: pass.id, method: "cash", lines: [{ kind: "pass", title: "10 сеансов", qty: 1, amount: 200 }] });
    expect(byKey["altegio:tx:9004"].lines).toEqual([{ kind: "good", title: "Полотенце", qty: 1, amount: 15 }]);
    expect(JSON.stringify(pays.map((p) => p.raw))).not.toContain("29123456"); // the phone lives only in the contact
    expect(await D().select().from(S().expenses)).toMatchObject([{ business: "polar", amountCents: 50000, supplier: "SIA Telpa", status: "confirmed", source: "altegio", clientKey: "altegio:tx:9003" }]);

    // «Получено» for Polar now has a source and counts the money of Altegio
    const { received } = await import("@/lib/numbers/revenue");
    const rec = await received(["polar"], { from: "2026-11-01", to: "2026-11-30" } as never);
    expect(rec.noSource).toBeUndefined();
    expect(rec.value).toBe(4000);
    // the card of the import
    const ov = await imp.importOverview();
    expect(ov.totals).toMatchObject({ clients: 2, records: 2, passes: 1, certificates: 1, payments: 3, paymentsCents: 24000, expenses: 1, expensesCents: 50000 });
    expect(ov.last).toMatchObject({ status: "done", errors: [] });
  });

  it("повторный импорт обновляет, не дублирует", async () => {
    await importAll();
    const count = async () => Object.fromEntries(await Promise.all(["contacts", "polar_client_cards", "bookings", "passes", "certificates", "payments", "expenses", "price_items", "polar_staff", "polar_directory"].map(async (t) =>
      [t, ((await D().execute(sql.raw(`select count(*)::int as n from ${t}`))) as unknown as { n: number }[])[0].n])));
    const first = await count();
    FIX.clients[0].discount = 15;
    try {
      await importAll();
      expect(await count()).toEqual(first);
      const [card] = await D().select().from(S().polarClientCards).where(eq(S().polarClientCards.altegioClientId, "1001"));
      expect(card.discountPercent).toBe("15.00");
      expect((await settings.getSetting("polar.resources")).filter((r) => r.key.startsWith("alt_"))).toHaveLength(4);
    } finally { FIX.clients[0].discount = 10; }
  });

  it("оплату, уже внесённую в панели за тот же визит, второй раз не добавляет", async () => {
    await importAll();
    await D().delete(S().payments).where(eq(S().payments.clientKey, "altegio:tx:9001"));
    const [b] = await D().select().from(S().bookings).where(eq(S().bookings.id, "7001"));
    await D().insert(S().payments).values({ business: "polar", contactId: b.contactId!, bookingId: "7001", amount: "25.00", method: "card", clientKey: "panel-form-1" });
    await importAll();
    expect((await D().select().from(S().payments).where(eq(S().payments.bookingId, "7001"))).map((p) => p.clientKey)).toEqual(["panel-form-1"]);
  });

  it("сбой Altegio: запуск останавливается на месте и продолжается оттуда же, ошибка — человеческими словами", async () => {
    failTransactions = true;
    const { r, run } = await importAll();
    expect(r.status).toBe("failed");
    const [stopped] = await D().select().from(S().altegioImportRuns).where(eq(S().altegioImportRuns.id, run.id));
    expect(stopped.cursor).toMatchObject({ step: "transactions", page: 1 });
    expect(calls.filter((c) => c.path === "/transactions/1359921")).toHaveLength(client.MAX_TRIES); // retried, then stopped
    const ov = await imp.importOverview();
    expect(ov.last?.errors[0].text).toBe("Оплаты и расходы: у Altegio сбой на их стороне. Продолжим позже.");
    failTransactions = false; calls = [];
    const again = await importAll();
    expect(again.run.id).toBe(run.id);
    expect(again.r.status).toBe("done");
    expect(calls.some((c) => c.path === "/records/1359921" || c.path === "/clients/1359921")).toBe(false); // continued, not restarted
    expect(await D().select().from(S().payments)).toHaveLength(3);
  });

  it("ничего не уходит наружу: ни уведомлений, ни задач, ни ИИ, ни конверсий, ни сторонних адресов", async () => {
    const { setFeatureFlag, clearFeatureFlagCache } = await import("@/lib/auth/flags");
    await importAll();
    expect(globalFetch).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
    for (const t of ["notifications", "tasks", "ai_runs", "messages", "conversion_events", "conversion_deliveries", "lead_attribution", "touchpoints", "approvals"]) {
      expect(((await D().execute(sql.raw(`select count(*)::int as n from ${t}`))) as unknown as { n: number }[])[0].n, t).toBe(0);
    }
    // the conversion scan (Meta CAPI / Google) and the lead linking skip the historic records even when switched on
    await setFeatureFlag("conversions.meta", true); clearFeatureFlagCache();
    await D().insert(S().conversionDestinations).values({ business: "polar", platform: "meta", externalAccountId: "123", mode: "test" });
    const { scanConversions } = await import("@/lib/conversions/enqueue");
    expect(await scanConversions(new Date("2026-11-12T10:00:00Z"))).toEqual({ created: 0 });
    const { linkAltegioBookings } = await import("@/lib/tracking/altegio");
    expect(await linkAltegioBookings({ ids: ["7001", "7002"] })).toEqual({ linked: 0, newLeads: 0 });
    expect(await D().select().from(S().leadAttribution)).toHaveLength(0);
  });

  it("ночная сверка: клиенты, абонементы и оплаты за 7 дней, без записей и без истории", async () => {
    await importAll();
    calls = [];
    const run = await imp.createRun("nightly", null, new Date("2026-11-22T01:00:00Z"));
    expect(run.sinceDay).toBe("2026-11-15");
    expect((await imp.runImport(run.id)).status).toBe("done");
    expect(calls.find((c) => c.path === "/clients/1359921")?.query.get("changed_after")).toBe("2026-11-15T00:00:00");
    expect(calls.find((c) => c.path === "/transactions/1359921")?.query.get("start_date")).toBe("2026-11-15");
    expect(calls.some((c) => c.path === "/records/1359921" || c.path.endsWith("/history"))).toBe(false);
    expect(await D().select().from(S().payments)).toHaveLength(3);
  });
});

// ------------------------------------------------------------------ 3. the limit queue

describe("лимит Altegio: 200 запросов в минуту, 5 в секунду", () => {
  it("очередь не пропускает больше 5 за секунду и 200 за минуту", async () => {
    const lim = new client.RateLimiter();
    const t0 = vnow, stamps: number[] = [];
    for (let i = 0; i < 450; i++) { await lim.take(); stamps.push(vnow); }
    for (let i = 0; i < stamps.length; i++) {
      expect(stamps.filter((s) => s >= stamps[i] && s < stamps[i] + 1000).length).toBeLessThanOrEqual(5);
      expect(stamps.filter((s) => s >= stamps[i] && s < stamps[i] + 60_000).length).toBeLessThanOrEqual(200);
    }
    expect(vnow - t0).toBeGreaterThanOrEqual(120_000); // 450 requests need at least two full minutes
  });

  it("каждый запрос клиента проходит через общую очередь; 429 с Retry-After повторяется после паузы", async () => {
    await connect();
    const c = (await creds.altegioCreds())!;
    let n = 0;
    client.setAltegioFetch(async () => (++n === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "3" } }) : ok({ id: 1 })));
    const t0 = vnow;
    await client.altegioCall(c, "GET", "/locations/1359921");
    expect(n).toBe(2);
    expect(vnow - t0).toBeGreaterThanOrEqual(3000);
    const stamps: number[] = [];
    client.setAltegioFetch(async () => { stamps.push(vnow); return ok([]); });
    for (let i = 0; i < 12; i++) await client.altegioCall(c, "GET", "/accounts/1359921");
    for (let i = 5; i < stamps.length; i++) expect(stamps[i] - stamps[i - 5]).toBeGreaterThanOrEqual(1000);
  });
});

// ------------------------------------------------------------------ 4. Polar texts never reach the AI

describe("тексты клиентов Polar не попадают в ИИ", () => {
  it("карточка Altegio и комментарии — запрещённые для ИИ поля; контекст с ними отклоняется до вызова модели", async () => {
    await connect();
    await importAll();
    const cls = await import("@/lib/ai/classes");
    for (const bad of [{ polarClientCard: { id: 1 } }, { a: { altegio_comment: "x" } }, { altegioComment: "x" }, { polar_client_cards: [] }]) {
      expect(cls.scanForForbidden(bad).forbiddenKeys.length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
    const ai = await import("@/lib/ai");
    const aiClient = await import("@/lib/ai/client");
    ai.defineAgent({
      key: "t_altegio_card", title: "Карточка", purpose: "x", input: z.object({}), output: z.object({ ok: z.boolean() }),
      context: async () => ({ facts: { polarClientCard: (await D().select().from(S().polarClientCards))[0] } }),
    });
    ai.defineAgent({
      key: "t_altegio_booking", title: "Запись", purpose: "x", input: z.object({}), output: z.object({ ok: z.boolean() }),
      context: async () => ({ facts: { booking: (await D().select().from(S().bookings).where(eq(S().bookings.id, "7001")))[0] } }),
    });
    const f = fixture(() => ({ ok: true }));
    aiClient.setFixtureClient(f.client);
    try {
      for (const key of ["t_altegio_card", "t_altegio_booking"]) {
        const r = await ai.runAgent(key, null, {}, { kind: "user", id: owner.id });
        expect(r.reason, key).toBe("special_category");
      }
      expect(f.calls).toHaveLength(0);
      // the imported clients are Polar clients: their text is blocked by the gate
      const { polarTextBlocked } = await import("@/lib/ai/polar-text");
      const ids = (await D().select({ id: S().contacts.id }).from(S().contacts).where(sql`${S().contacts.altegioClientId} is not null`)).map((x) => x.id);
      expect(await polarTextBlocked({ contactIds: ids })).toBe(true);
    } finally { aiClient.setFixtureClient(null); }
  });
});
