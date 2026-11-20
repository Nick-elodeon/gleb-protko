/** Пакет «Команда»: отключение сотрудника. Входы сбрасываются сразу, Telegram отвязывается, дела передаются или ждут карточки владельцу. */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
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
let feed: typeof import("@/lib/decisions/feed");
let assistant: typeof import("@/lib/assistant");
type U = Awaited<ReturnType<typeof mk>>;
let owner: U, ivan: U, olga: U;
const D = () => dbm.db();
const S = () => dbm.schema;
async function mk(email: string, role: "owner" | "manager" | "staff", job: string, businesses: string[], over: Record<string, unknown> = {}) {
  return (await D().insert(S().users).values({ email, name: email.split("@")[0], role, job, passwordHash: await auth.hashPassword("pw-pw-pw-pw-1"), businesses, ...over } as never).returning())[0];
}
const patch = async (id: string, body: unknown) => {
  const { PATCH } = await import("@/app/api/team/[id]/route");
  return PATCH(new Request(`https://polar.example.com/api/team/${id}`, { method: "PATCH", headers: { "content-type": "application/json", "x-forwarded-for": "10.2.2.2" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
};
const handover = async (id: string, to?: string) => {
  const { GET, POST } = await import("@/app/api/team/[id]/handover/route");
  const p = { params: Promise.resolve({ id }) };
  return to ? POST(new Request("https://polar.example.com/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ to }) }), p) : GET(new Request("https://polar.example.com/x"), p);
};
/** Токен входа в панель, как его выдаёт /api/auth/login. */
async function signIn(u: U) {
  jar.delete("psa_session");
  await auth.createSession({ userId: u.id, role: u.role, name: u.name, pv: auth.passwordVersion(u.passwordHash), sv: u.sessionVersion });
  return jar.get("psa_session")!;
}
async function work(userId: string) {
  const [c] = await D().insert(S().contacts).values({ name: "Клиент", businesses: ["homestory"] } as never).returning();
  const task = (title: string, business: "polar" | "homestory" | null, extra: Record<string, unknown> = {}) => D().insert(S().tasks).values({ title, business, assigneeId: userId, ...extra } as never).returning();
  const [t1] = await task("Позвонить", "homestory"); const [t2] = await task("Замер", "polar"); const [t3] = await task("Закрыта", null, { status: "done" });
  const [deal] = await D().insert(S().deals).values({ business: "homestory", contactId: c.id, title: "Кухня", stage: "new", ownerId: userId } as never).returning();
  const [lost] = await D().insert(S().deals).values({ business: "homestory", contactId: c.id, title: "Старая", stage: "new", status: "lost", ownerId: userId } as never).returning();
  const [conv] = await D().insert(S().conversations).values({ business: "homestory", channel: "whatsapp", externalId: "w1", contactId: c.id, assigneeId: userId } as never).returning();
  const [order] = await D().insert(S().orders).values({ number: 7001, contactId: c.id, kind: "sewing", assigneeId: userId, address: "Рига" } as never).returning();
  return { t1, t2, t3, deal, lost, conv, order };
}

beforeAll(async () => { dbm = await import("@/lib/db"); await resetDb(); auth = await import("@/lib/auth"); feed = await import("@/lib/decisions/feed"); assistant = await import("@/lib/assistant"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb(); jar.clear();
  owner = await mk("gleb@t.l", "owner", "owner", ["polar", "homestory"], { telegramChatId: "100" });
  ivan = await mk("ivan@t.l", "staff", "master", ["homestory"], { telegramChatId: "555", telegramLinkCode: "ABC12345", telegramLinkExpires: new Date(Date.now() + 600_000) });
  olga = await mk("olga@t.l", "manager", "manager", ["homestory"]);
  box.s = await auth.sessionFromUser(owner);
});

describe("входы и Telegram", () => {
  it("вход закрывается сразу, Telegram отвязан, код привязки сброшен, пароль не тронут; возврат доступа не оживляет старый вход", async () => {
    const old = await signIn(ivan);
    expect((await auth.readSessionToken(old))?.userId).toBe(ivan.id);
    expect((await assistant.userForChat("555"))?.id).toBe(ivan.id);
    const r = await patch(ivan.id, { active: false });
    expect(r.status).toBe(200);
    const [u] = await D().select().from(S().users).where(eq(S().users.id, ivan.id));
    expect(u).toMatchObject({ active: false, telegramChatId: null, telegramLinkCode: null, telegramLinkExpires: null, sessionVersion: 1, passwordHash: ivan.passwordHash, disabledBy: owner.id });
    expect(u.disabledAt).toBeInstanceOf(Date);
    expect(await auth.readSessionToken(old)).toBeNull();
    expect(await auth.verifyLogin("ivan@t.l", "pw-pw-pw-pw-1")).toBeNull();
    expect(await assistant.userForChat("555")).toBeNull();
    // вернули доступ: старый токен всё равно мёртв, вход с паролем работает, Telegram надо привязать заново
    expect((await patch(ivan.id, { active: true })).status).toBe(200);
    expect(await auth.readSessionToken(old)).toBeNull();
    const back = await auth.verifyLogin("ivan@t.l", "pw-pw-pw-pw-1");
    expect(back).not.toBeNull();
    const fresh = await signIn(back!);
    expect((await auth.readSessionToken(fresh))?.userId).toBe(ivan.id);
    expect(back!.telegramChatId).toBeNull();
    expect(back!.disabledAt).toBeNull();
  });

  it("в аудите видно, кто и когда отключил, и что Telegram снят", async () => {
    await patch(ivan.id, { active: false });
    const rows = await D().execute(sql`select actor_id, changes from audit_log where entity_type = 'user' and entity_id = ${ivan.id} order by id desc limit 1`);
    expect(rows[0].actor_id).toBe(owner.id);
    expect(rows[0].changes).toMatchObject({ active: [true, false], telegram: ["linked", null] });
  });

  it("сам себя и единственного владельца отключить нельзя; не владелец не может отключать", async () => {
    expect((await patch(owner.id, { active: false })).status).toBe(409);
    box.s = await auth.sessionFromUser(olga);
    expect((await patch(ivan.id, { active: false })).status).toBe(403);
    expect((await D().select().from(S().users).where(eq(S().users.id, ivan.id)))[0].active).toBe(true);
  });

  it("ссылки «Задать пароль» отключённого отзываются", async () => {
    const inv = await import("@/lib/team/invites");
    const a = await inv.createResetInvite(ivan.id, owner.id);
    await patch(ivan.id, { active: false });
    expect((await inv.previewInvite(a.token)).status).toBe("revoked");
  });
});

describe("передача дел", () => {
  it("вместе с отключением: задачи, сделки, переписки, заказы переходят выбранному; закрытое остаётся; получатель видит одно сообщение", async () => {
    const w = await work(ivan.id);
    const sum = await (await handover(ivan.id)).json();
    expect(sum.work).toMatchObject({ tasks: 2, deals: 1, conversations: 1, orders: 1, total: 5 });
    expect(sum.candidates.map((c: { id: string }) => c.id).sort()).toEqual([owner.id, olga.id].sort());
    expect(sum.line).toBe("2 задачи, 1 сделка, 1 переписка, 1 заказ");
    const owner2 = await mk("gleb2@t.l", "owner", "owner", ["polar", "homestory"]);
    const r = await patch(ivan.id, { active: false, handover: { to: owner2.id } });
    const d = await r.json();
    expect(d).toMatchObject({ handedOver: 5, left: { total: 0 } });
    const t = async (id: string) => (await D().select().from(S().tasks).where(eq(S().tasks.id, id)))[0];
    expect((await t(w.t1.id)).assigneeId).toBe(owner2.id);
    expect((await t(w.t1.id)).labels).toContain("от ivan");
    expect((await t(w.t2.id)).assigneeId).toBe(owner2.id);
    expect((await t(w.t3.id)).assigneeId).toBe(ivan.id); // закрытая остаётся
    expect((await D().select().from(S().deals).where(eq(S().deals.id, w.deal.id)))[0].ownerId).toBe(owner2.id);
    expect((await D().select().from(S().deals).where(eq(S().deals.id, w.lost.id)))[0].ownerId).toBe(ivan.id);
    expect((await D().select().from(S().conversations).where(eq(S().conversations.id, w.conv.id)))[0].assigneeId).toBe(owner2.id);
    expect((await D().select().from(S().orders).where(eq(S().orders.id, w.order.id)))[0].assigneeId).toBe(owner2.id);
    const note = await D().select().from(S().notifications).where(eq(S().notifications.userId, owner2.id));
    expect(note.filter((n) => n.kind === "watcher_update")).toHaveLength(1);
    expect(note.some((n) => n.kind === "team_handover")).toBe(false);
    // карточки владельцу нет: передано всё
    expect((await D().select().from(S().notifications).where(eq(S().notifications.kind, "team_handover")))).toHaveLength(0);
    // в аудите каждое переданное дело
    const a = await D().execute(sql`select count(*)::int as n from audit_log where actor_id = ${owner.id} and changes::text like ${"%" + ivan.id + "%"}`);
    expect(a[0].n).toBeGreaterThanOrEqual(5);
  });

  it("без выбора: дела остаются, владельцу приходит карточка в «Ждут меня» со ссылкой на экран передачи", async () => {
    const w = await work(ivan.id);
    const d = await (await patch(ivan.id, { active: false })).json();
    expect(d.left.total).toBe(5);
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, w.t1.id)))[0].assigneeId).toBe(ivan.id);
    const cards = await D().select().from(S().notifications).where(eq(S().notifications.kind, "team_handover"));
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ userId: owner.id });
    expect(cards[0].title).toContain("ivan");
    expect(cards[0].body).toContain("2 задачи");
    const mine = await feed.decisionsFeed(await auth.sessionFromUser(owner), "mine");
    const item = mine.find((i) => i.notificationId === cards[0].id);
    expect(item).toBeTruthy();
    expect(item!.href).toBe(`/settings/team?handover=${ivan.id}`);
    // передали позже тому, кто ведёт только HomeStory: задача Polar осталась, карточка ещё ждёт
    const part = await (await handover(ivan.id, olga.id)).json();
    expect(part.left).toMatchObject({ tasks: 1, total: 1 });
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, w.t1.id)))[0].assigneeId).toBe(olga.id);
    expect((await D().select().from(S().notifications).where(eq(S().notifications.id, cards[0].id)))[0].resolvedAt).toBeNull();
    // остаток владельцу: всё передано, карточка закрыта
    expect((await (await handover(ivan.id, owner.id)).json()).left.total).toBe(0);
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, w.t2.id)))[0].assigneeId).toBe(owner.id);
    const after = (await D().select().from(S().notifications).where(eq(S().notifications.id, cards[0].id)))[0];
    expect(after.resolvedAt).toBeInstanceOf(Date);
    expect((await feed.decisionsFeed(await auth.sessionFromUser(owner), "mine")).some((i) => i.notificationId === cards[0].id)).toBe(false);
  });

  it("получатель без нужного бизнеса принимает только своё; остальное остаётся и карточка ждёт", async () => {
    const w = await work(ivan.id);
    const polar = await mk("anna@t.l", "manager", "admin", ["polar"]);
    const d = await (await patch(ivan.id, { active: false, handover: { to: polar.id } })).json();
    // Polar-задача ушла, всё HomeStory (задача, сделка, переписка, заказ) осталось
    expect(d.moved).toMatchObject({ tasks: 1, total: 1 });
    expect(d.left).toMatchObject({ tasks: 1, deals: 1, conversations: 1, orders: 1, total: 4 });
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, w.t2.id)))[0].assigneeId).toBe(polar.id);
    expect((await D().select().from(S().notifications).where(eq(S().notifications.kind, "team_handover")))).toHaveLength(1);
    // остаток передают владельцу: карточка закрыта
    expect((await (await handover(ivan.id, owner.id)).json()).left.total).toBe(0);
    expect((await D().select().from(S().notifications).where(and(eq(S().notifications.kind, "team_handover"), sql`resolved_at is null`)))).toHaveLength(0);
  });

  it("нельзя передать отключённому, самому себе или чужому не-владельцу; нет дел: нет карточки", async () => {
    await work(ivan.id);
    const gone = await mk("gone@t.l", "manager", "manager", ["homestory"], { active: false });
    expect((await patch(ivan.id, { active: false, handover: { to: gone.id } })).status).toBe(422);
    expect((await patch(ivan.id, { active: false, handover: { to: ivan.id } })).status).toBe(422);
    expect((await D().select().from(S().users).where(eq(S().users.id, ivan.id)))[0].active).toBe(true);
    box.s = await auth.sessionFromUser(olga);
    expect((await handover(ivan.id)).status).toBe(403);
    expect((await handover(ivan.id, olga.id)).status).toBe(403);
    box.s = await auth.sessionFromUser(owner);
    const empty = await mk("empty@t.l", "staff", "master", ["homestory"]);
    expect((await patch(empty.id, { active: false })).status).toBe(200);
    expect((await D().select().from(S().notifications).where(eq(S().notifications.kind, "team_handover")))).toHaveLength(0);
  });
});
