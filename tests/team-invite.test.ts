/** Пакет «Команда» (S15): приглашение по ссылке: создание, приём, срок 72 ч, одноразовость, отзыв, журнал. Токен в базе не хранится. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n)! } : undefined), set: (n: string, v: string) => { jar.set(n, v); }, delete: (n: string) => { jar.delete(n); } }),
  headers: async () => new Headers(),
}));
const box: { s: unknown } = { s: null };
vi.mock("@/lib/auth", async (orig) => ({ ...(await orig<typeof import("@/lib/auth")>()), requireSession: async () => box.s }));

let dbm: typeof import("@/lib/db");
let auth: typeof import("@/lib/auth");
let inv: typeof import("@/lib/team/invites");
let nav: typeof import("@/lib/nav-role");
let owner: Awaited<ReturnType<typeof mk>>;
async function mk(email: string, role: "owner" | "manager" | "staff", over: Record<string, unknown> = {}) {
  return (await dbm.db().insert(dbm.schema.users).values({ email, name: email.split("@")[0], role, job: role === "owner" ? "owner" : "manager", passwordHash: "x", businesses: ["polar", "homestory"], ...over } as never).returning())[0];
}
const H = (ip = "10.1.1.1") => ({ "content-type": "application/json", "x-forwarded-for": ip });
const create = async (body: Record<string, unknown>) => {
  const { POST } = await import("@/app/api/team/invites/route");
  return POST(new Request("https://polar.example.com/api/team/invites", { method: "POST", headers: H(), body: JSON.stringify(body) }));
};
const accept = async (token: string, body: Record<string, unknown>, ip?: string) => {
  const { POST } = await import("@/app/api/invite/[token]/route");
  return POST(new Request(`https://polar.example.com/api/invite/${token}`, { method: "POST", headers: H(ip), body: JSON.stringify(body) }), { params: Promise.resolve({ token }) });
};
const tokenOf = (url: string) => url.split("/invite/")[1];
const PW = "correct-horse-battery";
const rows = () => dbm.db().select().from(dbm.schema.teamInvites);

beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); auth = await import("@/lib/auth"); inv = await import("@/lib/team/invites"); nav = await import("@/lib/nav-role"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); jar.clear(); owner = await mk("gleb@t.l", "owner"); box.s = await auth.sessionFromUser(owner); });

describe("создание", () => {
  it("владелец создаёт ссылку на 72 часа; в базе только отпечаток токена, не сам токен", async () => {
    const r = await create({ nameHint: "Анна", job: "admin", businesses: ["polar"], locale: "lv" });
    expect(r.status).toBe(200);
    const d = await r.json();
    expect(d.url).toMatch(/^https:\/\/polar\.example\.com\/invite\/[A-Za-z0-9_-]{43}$/);
    const token = tokenOf(d.url);
    const [row] = await rows();
    expect(row.tokenHash).toBe(inv.hashToken(token));
    expect(row.tokenHash).not.toContain(token);
    expect(JSON.stringify(row)).not.toContain(token);
    expect(row).toMatchObject({ kind: "join", job: "admin", role: "manager", businesses: ["polar"], locale: "lv", nameHint: "Анна", createdBy: owner.id, acceptedAt: null, revokedAt: null });
    expect(row.expiresAt.getTime() - row.createdAt.getTime()).toBe(72 * 3600_000);
    // в журнале аудита тоже нет токена
    const audit = await dbm.db().execute(sql`select changes::text as c from audit_log where entity_type = 'user_invite'`);
    expect(JSON.stringify(audit)).not.toContain(token);
    expect(audit.length).toBeGreaterThan(0);
  });

  it("менеджер и мастер не могут создавать и смотреть приглашения; владельца приглашением не сделать", async () => {
    for (const [role, job] of [["manager", "manager"], ["staff", "master"]] as const) {
      const u = await mk(`${job}@t.l`, role, { job });
      box.s = await auth.sessionFromUser(u);
      expect((await create({ job: "master", businesses: ["polar"] })).status).toBe(403);
      const { GET } = await import("@/app/api/team/invites/route");
      expect((await GET()).status).toBe(403);
    }
    box.s = await auth.sessionFromUser(owner);
    expect((await create({ job: "owner", businesses: ["polar"] })).status).toBe(422);
    expect((await create({ job: "admin", businesses: [] })).status).toBe(400);
    expect(await rows()).toHaveLength(0);
  });

  it("права-флаги и лимит попадают в приглашение", async () => {
    const d = await (await create({ job: "manager", businesses: ["homestory"], flags: { finance: true, approve: true }, approveLimitEur: 150 })).json();
    const [row] = await rows();
    expect(row).toMatchObject({ canFinance: true, canApprove: true, canHealth: false, canExport: false, approveLimitCents: 15000 });
    expect(d.id).toBe(row.id);
  });
});

describe("приём", () => {
  it("человек задаёт имя и пароль, получает сессию и свою роль, бизнес, язык; меню по должности", async () => {
    const d = await (await create({ nameHint: "Марта", job: "admin", businesses: ["polar"], locale: "lv" })).json();
    const token = tokenOf(d.url);
    const pre = await inv.previewInvite(token);
    expect(pre.status).toBe("pending");
    const r = await accept(token, { name: "Марта Озола", password: PW });
    expect(r.status).toBe(200);
    expect((await r.json()).login).toBe("marta.ozola@team");
    const [u] = await dbm.db().select().from(dbm.schema.users).where(eq(dbm.schema.users.email, "marta.ozola@team"));
    expect(u).toMatchObject({ name: "Марта Озола", job: "admin", role: "manager", businesses: ["polar"], locale: "lv", active: true, canFinance: false });
    expect(u.lastLoginAt).toBeInstanceOf(Date);
    expect(await auth.verifyLogin("marta.ozola@team", PW)).not.toBeNull();
    // сессия выдана сразу и ведёт в её меню: записи Polar есть, заказы HomeStory и деньги нет
    const s = await auth.readSessionToken(jar.get("psa_session"));
    expect(s?.userId).toBe(u.id);
    const menu = nav.visibleNav(s);
    expect(menu).toContain("bookings");
    expect(menu).not.toContain("orders");
    expect(menu).not.toContain("money");
    expect(jar.get("gp_lang")).toBe("lv");
    // журнал: кто пригласил и кто принял
    const [j] = await inv.listInvites();
    expect(j).toMatchObject({ status: "accepted", createdByName: "gleb", acceptedUserName: "Марта Озола" });
    expect(j.acceptedAt).toBeInstanceOf(Date);
    // аудит приёма
    const a = await dbm.db().execute(sql`select 1 from audit_log where entity_type = 'user' and entity_id = ${u.id} and action = 'create'`);
    expect(a.length).toBe(1);
  });

  it("логин можно задать свой; занятый логин и короткий пароль отклоняются и не сжигают ссылку", async () => {
    const token = tokenOf((await (await create({ job: "master", businesses: ["homestory"] })).json()).url);
    expect((await accept(token, { name: "Пётр", password: "short" })).status).toBe(422);
    expect((await accept(token, { name: "", password: PW })).status).toBe(422);
    expect((await accept(token, { name: "Пётр", password: PW, email: "не почта" })).status).toBe(422);
    expect((await accept(token, { name: "Пётр", password: PW, email: "gleb@t.l" })).status).toBe(409);
    expect((await inv.previewInvite(token)).status).toBe("pending");
    expect(await dbm.db().select().from(dbm.schema.users)).toHaveLength(1);
    const ok = await accept(token, { name: "Пётр", password: PW, email: "Petr@Team.lv" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).login).toBe("petr@team.lv");
  });

  it("одноразовость: вторая попытка по той же ссылке отказывает, второго человека нет; два запроса одновременно — один человек", async () => {
    const token = tokenOf((await (await create({ job: "manager", businesses: ["polar", "homestory"] })).json()).url);
    const [a, b] = await Promise.all([accept(token, { name: "Ольга", password: PW }, "10.3.3.1"), accept(token, { name: "Ольга Б", password: PW }, "10.3.3.2")]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect((await dbm.db().select().from(dbm.schema.users)).filter((u) => u.role !== "owner")).toHaveLength(1);
    const again = await accept(token, { name: "Кто-то", password: PW });
    expect([409, 410]).toContain(again.status);
    expect((await inv.previewInvite(token)).status).toBe("accepted");
  });

  it("срок: через 72 часа ссылка мертва, за минуту до срока жива", async () => {
    const t0 = new Date("2026-11-20T10:00:00Z");
    const { token } = await inv.createInvite({ actorId: owner.id, job: "smm", businesses: ["polar"], now: t0 });
    expect((await inv.previewInvite(token, new Date(t0.getTime() + 72 * 3600_000 - 60_000))).status).toBe("pending");
    expect((await inv.previewInvite(token, new Date(t0.getTime() + 72 * 3600_000))).status).toBe("expired");
    await expect(inv.acceptInvite(token, { name: "Мария", password: PW }, new Date(t0.getTime() + 73 * 3600_000))).rejects.toThrow(/не работает/);
    expect(await dbm.db().select().from(dbm.schema.users)).toHaveLength(1);
    const live = await inv.acceptInvite(token, { name: "Мария", password: PW }, new Date(t0.getTime() + 71 * 3600_000));
    expect(live.user.job).toBe("smm");
    const [j] = await inv.listInvites(new Date(t0.getTime() + 80 * 3600_000));
    expect(j.status).toBe("accepted");
  });

  it("неизвестный токен и мусор в адресе: 410 и без утечек; частые промахи упираются в лимит", async () => {
    expect((await inv.previewInvite("x")).status).toBe("unknown");
    expect((await inv.previewInvite("A".repeat(43))).status).toBe("unknown");
    let last = 0;
    for (let i = 0; i < 22; i++) last = (await accept("B".repeat(43), { password: PW }, "10.9.9.9")).status;
    expect(last).toBe(429);
  });
});

describe("отзыв и журнал", () => {
  it("отозванная ссылка не принимается; повторный отзыв и отзыв принятой отказывают; менеджер отзывать не может", async () => {
    const d = await (await create({ job: "master", businesses: ["homestory"], nameHint: "Иван" })).json();
    const token = tokenOf(d.url);
    const { DELETE } = await import("@/app/api/team/invites/[id]/route");
    const del = (id: string) => DELETE(new Request("https://polar.example.com/x", { method: "DELETE" }), { params: Promise.resolve({ id }) });
    box.s = await auth.sessionFromUser(await mk("m@t.l", "manager"));
    expect((await del(d.id)).status).toBe(403);
    box.s = await auth.sessionFromUser(owner);
    expect((await del(d.id)).status).toBe(200);
    expect((await del(d.id)).status).toBe(409);
    expect((await accept(token, { name: "Иван", password: PW })).status).toBe(410);
    const [j] = await inv.listInvites();
    expect(j).toMatchObject({ status: "revoked", revokedByName: "gleb" });
    // принятую отозвать нельзя
    const t2 = await inv.createInvite({ actorId: owner.id, job: "master", businesses: ["polar"] });
    await inv.acceptInvite(t2.token, { name: "Яна", password: PW });
    expect((await del(t2.invite.id)).status).toBe(409);
    const missing = await del("00000000-0000-4000-8000-000000000000");
    expect(missing.status).toBe(404);
  });
});

describe("новая ссылка «Задать пароль»", () => {
  it("вместо временного пароля: человек сам задаёт пароль, старая ссылка отзывается, старый пароль перестаёт работать", async () => {
    const hash = await auth.hashPassword("old-password-123");
    const anna = await mk("anna@t.l", "manager", { passwordHash: hash });
    const a = await inv.createResetInvite(anna.id, owner.id);
    const b = await inv.createResetInvite(anna.id, owner.id);
    expect((await inv.previewInvite(a.token)).status).toBe("revoked");
    const r = await accept(b.token, { password: PW });
    expect(r.status).toBe(200);
    expect(await auth.verifyLogin("anna@t.l", "old-password-123")).toBeNull();
    expect(await auth.verifyLogin("anna@t.l", PW)).not.toBeNull();
    expect(jar.get("psa_session")).toBeTruthy();
    expect(await dbm.db().select().from(dbm.schema.users)).toHaveLength(2); // нового человека не появилось
  });
  it("отключённому ссылку не выдать; маршрут отдаёт ссылку владельцу, другим 403", async () => {
    const anna = await mk("anna@t.l", "manager", { active: false });
    await expect(inv.createResetInvite(anna.id, owner.id)).rejects.toThrow(/доступ закрыт/i);
    const { POST } = await import("@/app/api/team/[id]/invite-link/route");
    const bob = await mk("bob@t.l", "manager");
    const call = (id: string) => POST(new Request("https://polar.example.com/x", { method: "POST" }), { params: Promise.resolve({ id }) });
    expect((await call(bob.id)).status).toBe(200);
    box.s = await auth.sessionFromUser(bob);
    expect((await call(bob.id)).status).toBe(403);
  });
});
