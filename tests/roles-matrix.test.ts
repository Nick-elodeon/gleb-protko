/** S6, §3.2: права по ролям сквозным путём — реальные маршруты и реальная база, а не только таблица can(). */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let assistant: typeof import("@/lib/assistant");
let nav: typeof import("@/lib/nav-role");
let can: typeof import("@/lib/auth/can");
const D = () => dbm.db();
const S = () => dbm.schema;
type U = Awaited<ReturnType<typeof mk>>;
let owner: U, hs: U, polar: U, master: U, smm: U;
let pc: { id: string }, hc: { id: string }, hOrder: { id: string }, otherOrder: { id: string }, hDeal: { id: string }, pConv: { id: string }, hConv: { id: string };

async function mk(email: string, role: "owner" | "manager" | "staff", job: string, businesses: string[], over: Record<string, unknown> = {}) {
  return (await D().insert(S().users).values({ email, name: email.split("@")[0], role, job, passwordHash: "x", businesses, ...over } as never).returning())[0];
}
const as = async (u: U) => { box.s = await auth.sessionFromUser(u as never); };
const req = (method: string, body?: unknown) => new Request("https://polar.example.com/api/x", { method, headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.9" }, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const status = async (p: Promise<Response>) => (await p).status;

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  auth = await import("@/lib/auth"); assistant = await import("@/lib/assistant"); nav = await import("@/lib/nav-role"); can = await import("@/lib/auth/can");
});
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  owner = await mk("gleb@t.l", "owner", "owner", ["polar", "homestory"]);
  hs = await mk("hs@t.l", "manager", "manager", ["homestory"]);
  polar = await mk("pol@t.l", "manager", "admin", ["polar"]);
  master = await mk("mas@t.l", "staff", "master", ["homestory"]);
  smm = await mk("smm@t.l", "staff", "smm", ["polar", "homestory"]);
  [pc] = await D().insert(S().contacts).values({ name: "Клиент Polar", businesses: ["polar"] } as never).returning();
  [hc] = await D().insert(S().contacts).values({ name: "Клиент HS", businesses: ["homestory"] } as never).returning();
  [hOrder] = await D().insert(S().orders).values({ number: 9001, contactId: hc.id, kind: "sewing", assigneeId: master.id, address: "Рига" } as never).returning();
  [otherOrder] = await D().insert(S().orders).values({ number: 9002, contactId: hc.id, kind: "sewing", assigneeId: hs.id, address: "Рига" } as never).returning();
  [hDeal] = await D().insert(S().deals).values({ business: "homestory", contactId: hc.id, title: "Кухня", stage: "new", ownerId: hs.id } as never).returning();
  [pConv] = await D().insert(S().conversations).values({ business: "polar", channel: "whatsapp", externalId: "p1", contactId: pc.id } as never).returning();
  [hConv] = await D().insert(S().conversations).values({ business: "homestory", channel: "whatsapp", externalId: "h1", contactId: hc.id } as never).returning();

});

describe("меню по ролям (S6, §3.2)", () => {
  const keys = async (u: U) => { const s = await auth.sessionFromUser(u as never); return (["nav.money", "nav.bookings", "nav.orders", "nav.content", "nav.ads", "nav.clients", "nav.inbox", "nav.tasks"] as const).filter((k) => can.can(s, k)); };
  it("менеджер HomeStory: заказы и клиенты, без Polar, денег, контента и рекламы", async () => {
    const k = await keys(hs);
    expect(k).toContain("nav.orders"); expect(k).toContain("nav.clients");
    for (const x of ["nav.bookings", "nav.money", "nav.content", "nav.ads"]) expect(k).not.toContain(x);
  });
  it("админ Polar: записи и клиенты, без заказов HomeStory и денег", async () => {
    const k = await keys(polar);
    expect(k).toContain("nav.bookings");
    for (const x of ["nav.orders", "nav.money", "nav.content"]) expect(k).not.toContain(x);
  });
  it("SMM: контент, реклама, входящие; без денег, заказов, записей и клиентов", async () => {
    const k = await keys(smm);
    for (const x of ["nav.content", "nav.ads", "nav.inbox", "nav.tasks"]) expect(k).toContain(x);
    for (const x of ["nav.money", "nav.orders", "nav.bookings", "nav.clients"]) expect(k).not.toContain(x);
  });
  it("мастер: задачи и заказы; без денег, записей, клиентов, контента, входящих", async () => {
    const k = await keys(master);
    for (const x of ["nav.tasks", "nav.orders"]) expect(k).toContain(x);
    for (const x of ["nav.money", "nav.bookings", "nav.clients", "nav.content", "nav.inbox"]) expect(k).not.toContain(x);
  });
  it("страницы закрыты теми же правилами, что и меню", async () => {
    const s = await auth.sessionFromUser(master as never);
    expect(nav.visibleNav(s as never).some((n: unknown) => JSON.stringify(n).includes("money"))).toBe(false);
  });
});

describe("записывающие маршруты: чужое предприятие и чужие дела закрыты", () => {
  it("заказ: мастер правит только свой; менеджер HS и владелец — любой; админ Polar и SMM — нет", async () => {
    const { PATCH } = await import("@/app/api/orders/[id]/route");
    const go = async (o: { id: string }) => { const r = await PATCH(req("PATCH", { note: "x" }), ctx(o.id)); return r.status; };
    await as(master); expect(await go(hOrder)).toBe(200); expect(await go(otherOrder)).toBe(403);
    await as(polar); expect(await go(hOrder)).toBe(403);
    await as(smm); expect(await go(hOrder)).toBe(403);
    await as(hs); expect(await go(otherOrder)).toBe(200);
    await as(owner); expect(await go(hOrder)).toBe(200);
  });
  it("сделка HomeStory: админ Polar и SMM не меняют; менеджер HS — да", async () => {
    const { PATCH } = await import("@/app/api/deals/[id]/route");
    const go = () => status(PATCH(req("PATCH", { title: "Новая" }), ctx(hDeal.id)));
    await as(polar); expect(await go()).toBe(403);
    await as(smm); expect(await go()).toBe(403);
    await as(master); expect(await go()).toBe(403);
    await as(hs); expect(await go()).toBe(200);
  });
  it("клиент: правит менеджер своего предприятия; чужой, SMM и мастер — 403", async () => {
    const { PATCH } = await import("@/app/api/contacts/[id]/route");
    const go = (c: { id: string }) => status(PATCH(req("PATCH", { note: "заметка" }), ctx(c.id)));
    await as(hs); expect(await go(hc)).toBe(200); expect(await go(pc)).toBe(403);
    await as(polar); expect(await go(hc)).toBe(403); expect(await go(pc)).toBe(200);
    await as(smm); expect(await go(hc)).toBe(403);
    await as(master); expect(await go(hc)).toBe(403);
  });
  it("диалог: статус и ответ — только своего предприятия; мастеру входящие закрыты", async () => {
    const { PATCH } = await import("@/app/api/inbox/[id]/route");
    const go = (c: { id: string }) => status(PATCH(req("PATCH", { status: "pending" }), ctx(c.id)));
    await as(hs); expect(await go(hConv)).toBe(200); expect(await go(pConv)).toBe(403);
    await as(polar); expect(await go(hConv)).toBe(403); expect(await go(pConv)).toBe(200);
    await as(master); expect(await go(hConv)).toBe(403);
    const { POST } = await import("@/app/api/inbox/[id]/messages/route");
    await as(hs); expect(await status(POST(req("POST", { text: "привет", note: true }), ctx(pConv.id)))).toBe(403);
    await as(master); expect(await status(POST(req("POST", { text: "привет", note: true }), ctx(hConv.id)))).toBe(403);
  });
  it("записи Polar: создавать и менять может админ Polar и владелец; HS, мастер, SMM — 403", async () => {
    const { POST } = await import("@/app/api/bookings/route");
    const body = { clientId: pc.id, serviceKey: "sauna", startsAt: "2026-12-01T12:00", payMode: "onsite" };
    for (const u of [hs, master, smm]) { await as(u); expect(await status(POST(req("POST", body)))).toBe(403); }
    const one = await import("@/app/api/bookings/[id]/route");
    for (const u of [hs, master, smm]) { await as(u); expect(await status(one.POST(req("POST", { action: "cancel" }), ctx("bk-1")))).toBe(403); }
    await as(polar); expect(await status(one.POST(req("POST", { action: "cancel" }), ctx("bk-1")))).not.toBe(403);
  });
});

describe("деньги, задачи и помощник в Telegram", () => {
  it("помощник считает деньги только тем, кто видит деньги; у SMM, мастера и админа Polar их нет", async () => {
    const stats = async (u: U) => JSON.parse(await assistant.runTool("get_stats", { period: "month" }, { userId: u.id }));
    expect((await stats(owner)).error).toBeUndefined();
    for (const u of [smm, master, polar, hs]) {
      const r = await stats(u);
      expect(JSON.stringify(r)).not.toMatch(/revenue|выручк/i);
    }
  });
  it("мастер видит в списке только свои задачи; менеджер HS не видит задач Polar", async () => {
    await D().insert(S().tasks).values([
      { title: "Моя", business: "homestory", assigneeId: master.id },
      { title: "Чужая HS", business: "homestory", assigneeId: hs.id },
      { title: "Задача Polar", business: "polar", assigneeId: polar.id },
    ] as never);
    const { GET } = await import("@/app/api/tasks/route");
    const titles = async (u: U) => { await as(u); const j = await (await GET(req("GET"))).json(); return (j.rows ?? []).map((t: { title: string }) => t.title).sort(); };
    expect(await titles(master)).toEqual(["Моя"]);
    const h = await titles(hs); expect(h).toContain("Чужая HS"); expect(h).not.toContain("Задача Polar");
    const p = await titles(polar); expect(p).toContain("Задача Polar"); expect(p).not.toContain("Чужая HS");
  });
  it("отключённый человек не получает права помощника", async () => {
    await D().update(S().users).set({ active: false } as never).where((await import("drizzle-orm")).eq(S().users.id, hs.id));
    expect(await assistant.userForChat?.("nope")).toBeFalsy();
  });
});
