/** S6 «Джарвис»: права помощника = права роли. Менеджер без «Финансы» не получает денег, голосовой вебхук только читает, лимит и ротация секрета. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let a: typeof import("@/lib/assistant");
let hook: typeof import("@/lib/assistant-webhook");
let envm: typeof import("@/lib/env");
let route: typeof import("@/app/api/assistant/tools/[name]/route");
const D = () => dbm.db();
const S = () => dbm.schema;
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, mgr: U, smm: U, master: U;

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  a = await import("@/lib/assistant"); hook = await import("@/lib/assistant-webhook"); envm = await import("@/lib/env");
  route = await import("@/app/api/assistant/tools/[name]/route");
});
afterAll(async () => { await D().execute(sql`truncate users restart identity cascade`); });
beforeEach(async () => {
  await D().execute(sql`truncate users, orders, payments, bookings, posts restart identity cascade`);
  hook.resetRateLimit();
  [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner", businesses: ["polar", "homestory"], telegramChatId: "1001" } as never).returning();
  [mgr] = await D().insert(S().users).values({ email: "m@t.l", name: "Анна", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"] } as never).returning();
  [smm] = await D().insert(S().users).values({ email: "s@t.l", name: "Мария", passwordHash: "x", role: "staff", job: "smm", businesses: ["polar", "homestory"] } as never).returning();
  [master] = await D().insert(S().users).values({ email: "w@t.l", name: "Иван", passwordHash: "x", role: "staff", job: "master", businesses: ["homestory"] } as never).returning();
});
const stats = async (u: U | null) => JSON.parse(await a.runTool("get_stats", { period: "month" }, { userId: u?.id ?? null }));

describe("get_stats: деньги только с правом", () => {
  it("владелец видит деньги и рекламу", async () => {
    const r = await stats(owner);
    expect(r).toHaveProperty("receivedEur");
    expect(r).toHaveProperty("adSpendEur");
    expect(r.noAccess).toBeUndefined();
  });
  it("менеджер без «Финансы» и без Polar: нет денег, нет визитов Polar, есть пояснение", async () => {
    const r = await stats(mgr);
    expect(r).not.toHaveProperty("receivedEur");
    expect(r).not.toHaveProperty("bookings");
    expect(r.noAccess).toMatch(/деньги/);
    expect(r.noAccess).toMatch(/Не называй/);
  });
  it("SMM: визиты Polar есть, денег нет", async () => {
    const r = await stats(smm);
    expect(r).not.toHaveProperty("receivedEur");
    expect(r).toHaveProperty("bookings");
  });
  it("чат без привязанного пользователя: денег нет вообще", async () => {
    const r = await stats(null);
    expect(r).not.toHaveProperty("receivedEur");
    expect(r).not.toHaveProperty("adSpendEur");
    expect(r.noAccess).toMatch(/привяжите/);
  });
});

describe("создание и отчёты по праву роли", () => {
  it("create_content и add_hypothesis: мастеру нельзя; weekly_report с деньгами только с finance.read", async () => {
    const denied = async (u: U, name: string, input: Record<string, unknown>) => JSON.parse(await a.runTool(name, input, { userId: u.id })).error;
    expect(await denied(master, "create_content", { title: "x", format: "post" })).toMatch(/Недоступно/);
    expect(await denied(master, "add_hypothesis", { text: "x" })).toMatch(/Недоступно/);
    expect(await denied(smm, "weekly_report", {})).toMatch(/Недоступно/);
    expect(await denied(mgr, "weekly_report", {})).toMatch(/Недоступно/);
  });
});

describe("голосовой вебхук", () => {
  const prev = process.env.ASSISTANT_TOOL_SECRET;
  afterAll(() => { process.env.ASSISTANT_TOOL_SECRET = prev; envm.resetEnvCache(); });
  const req = (secret?: string, body: unknown = {}) => new Request("https://polar.example.com/api/assistant/tools/x", { method: "POST", headers: { "content-type": "application/json", ...(secret ? { "x-assistant-secret": secret } : {}) }, body: JSON.stringify(body) });
  const secrets = (v: string) => { process.env.ASSISTANT_TOOL_SECRET = v; envm.resetEnvCache(); };

  it("readOnly: пишущие инструменты закрыты, читающие работают", async () => {
    const w = JSON.parse(await a.runTool("create_content", { title: "x", format: "post" }, { userId: owner.id, readOnly: true }));
    expect(w.error).toMatch(/только читает/);
    const r = JSON.parse(await a.runTool("list_upcoming", { days: 3 }, { userId: owner.id, readOnly: true }));
    expect(Array.isArray(r)).toBe(true);
    expect([...a.READ_TOOLS].sort()).toEqual(["get_stats", "list_upcoming"]);
  });

  it("секрет: без него 401, с ротацией «новый,старый» работают оба, чужой нет", async () => {
    secrets("new-secret,old-secret");
    expect(hook.authorized(req())).toBe(false);
    expect(hook.authorized(req("bad"))).toBe(false);
    expect(hook.authorized(req("new-secret"))).toBe(true);
    expect(hook.authorized(req("old-secret"))).toBe(true);
    secrets("");
    expect(hook.authorized(req("anything"))).toBe(false);
  });

  it("лимит 30 в минуту, окно скользящее, счётчик общий (в базе, а не в памяти процесса)", async () => {
    await hook.resetRateLimit();
    const t = 1_000_000_000_000;
    for (let i = 0; i < hook.MAX_PER_MINUTE; i++) expect(await hook.rateLimited(new Date(t + i))).toBe(false);
    expect(await hook.rateLimited(new Date(t + 100))).toBe(true);
    expect(await hook.rateLimited(new Date(t + 61_000))).toBe(false);
    // другой процесс видит тот же счётчик: строки лежат в таблице
    const { db } = await import("@/lib/db");
    const rows = await db().execute((await import("drizzle-orm")).sql`select coalesce(sum(count), 0)::int as n from rate_limits where key = 'assistant:voice'`) as unknown as { n: number }[];
    expect(rows[0].n).toBeGreaterThanOrEqual(hook.MAX_PER_MINUTE);
  });

  it("маршрут: 401 без секрета, 429 после лимита, пишущий инструмент отдаёт отказ, GET показывает только чтение", async () => {
    secrets("k1");
    const p = (name: string) => ({ params: Promise.resolve({ name }) });
    expect((await route.POST(req(), p("get_stats"))).status).toBe(401);
    const w = await route.POST(req("k1", { title: "x", format: "post" }), p("create_content"));
    expect(JSON.stringify(await w.json())).toMatch(/только читает|Недоступно/);
    const g = await route.GET(req("k1") as never);
    expect((await g.json()).tools.map((t: { name: string }) => t.name).sort()).toEqual(["get_stats", "list_upcoming"]);
    await hook.resetRateLimit();
    for (let i = 0; i < hook.MAX_PER_MINUTE; i++) await hook.rateLimited();
    expect((await route.POST(req("k1"), p("get_stats"))).status).toBe(429);
  });
});
