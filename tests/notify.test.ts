/**
 * Wave 1C: notification fan-out, «Решения» feed, delivery policy (mode, quiet hours, hourly digest), team (D-54).
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

let dbm: typeof import("@/lib/db");
let mut: typeof import("@/lib/mutate");
let fan: typeof import("@/lib/notify/fanout");
let tg: typeof import("@/lib/notify/telegram");
let feed: typeof import("@/lib/decisions/feed");
let acts: typeof import("@/lib/decisions/actions");
let auth: typeof import("@/lib/auth");
let team: typeof import("@/lib/crm/team");
const D = () => dbm.db();
const S = () => dbm.schema;

type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, anna: U, ivan: U;
const sent: { chatId: string; html: string; keyboard?: unknown }[] = [];
const fake = {
  send: async (chatId: string, html: string, keyboard?: unknown) => { sent.push({ chatId, html, keyboard }); return { message_id: 1000 + sent.length }; },
  answer: async () => {}, clearKeyboard: async () => {},
};

async function mkUser(email: string, name: string, role: "owner" | "manager" | "staff", job: string, chat?: string) {
  const [u] = await D().insert(S().users).values({ email, name, role, job: job as never, passwordHash: await auth.hashPassword("pw-123456789"), telegramChatId: chat ?? null }).returning();
  return u;
}
const notes = (userId: string) => D().select().from(S().notifications).where(eq(S().notifications.userId, userId));

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  mut = await import("@/lib/mutate");
  fan = await import("@/lib/notify/fanout");
  tg = await import("@/lib/notify/telegram");
  feed = await import("@/lib/decisions/feed");
  acts = await import("@/lib/decisions/actions");
  auth = await import("@/lib/auth");
  team = await import("@/lib/crm/team");
  owner = await mkUser("gleb@local", "Глеб", "owner", "owner", "100");
  anna = await mkUser("anna@local", "Анна", "manager", "manager", "200");
  ivan = await mkUser("ivan@local", "Иван", "staff", "master");
  tg.setTelegramTransport(fake);
});
beforeEach(() => { sent.length = 0; });

describe("fan-out (1C.1)", () => {
  it("assignment: the assignee is notified, the author of the action is not; the same fact is written once", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Позвонить Беловой", createdBy: owner.id, assigneeId: anna.id }).returning();
    const ids = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, taskNumber: t.number, title: t.title, to: anna.id, actorId: owner.id, actorName: "Глеб" }));
    expect(ids).toHaveLength(1);
    const again = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, taskNumber: t.number, title: t.title, to: anna.id, actorId: owner.id }));
    expect(again).toHaveLength(0);
    const self = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, title: t.title, to: owner.id, actorId: owner.id }));
    expect(self).toHaveLength(0);
    const [n] = (await notes(anna.id)).filter((x) => x.kind === "assigned");
    expect(n.title).toContain(`T-${t.number}`);
    expect(n.actions.map((a) => a.key)).toEqual(["done", "tomorrow", "open"]);
  });

  it("comment: watchers except the author; mentioned users get a mention, not a second comment notification; aggregation in 10 minutes", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Замер Ofuro", createdBy: owner.id, assigneeId: ivan.id }).returning();
    const entity = { type: "task", id: t.id };
    const { subscribe } = await import("@/lib/activity/subscriptions");
    await mut.withTx(async (tx) => {
      await subscribe(tx, owner.id, entity, "creator");
      await subscribe(tx, ivan.id, entity, "assignee");
      await subscribe(tx, anna.id, entity, "manual");
    });
    const c = (id: string, body: string) => ({ id, body, authorId: owner.id });
    const ids = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"];
    await mut.withTx((tx) => fan.fanoutComment(tx, c(ids[0], "@Анна проверь ширину"), entity, "Глеб", t.title, [anna.id]));
    const annaN = (await notes(anna.id)).filter((x) => x.entityId === t.id);
    expect(annaN.map((x) => x.kind)).toEqual(["mentioned"]);
    expect(annaN[0].dedupeKey).toBe(`mention:${ids[0]}`);
    expect((await notes(owner.id)).filter((x) => x.entityId === t.id)).toHaveLength(0);
    await mut.withTx((tx) => fan.fanoutComment(tx, c(ids[1], "второй"), entity, "Глеб", t.title, []));
    await mut.withTx((tx) => fan.fanoutComment(tx, c(ids[2], "третий"), entity, "Глеб", t.title, []));
    const ivanN = (await notes(ivan.id)).filter((x) => x.entityId === t.id);
    expect(ivanN).toHaveLength(1);
    expect(ivanN[0].title).toMatch(/^3 новых комментария/);
    expect(ivanN[0].body).toContain("третий");
    expect(ivanN[0].dedupeKey).toBe(`comment:${ids[0]}`); // 1B «✓ Видел» resolves by this key
    // Same comment twice → no duplicate.
    expect(await mut.withTx((tx) => fan.fanoutComment(tx, c(ids[0], "@Анна проверь ширину"), entity, "Глеб", t.title, [anna.id]))).toEqual([]);
  });

  it("review: the creator gets «Проверить» in «Решения», the owner who did not set the task does not; accept closes it", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Пошив штор", createdBy: anna.id, assigneeId: ivan.id, needsReview: true, reviewState: "requested", status: "waiting" }).returning();
    const annaS = await auth.sessionFromUser(anna), ownerS = await auth.sessionFromUser(owner);
    expect((await feed.decisionsFeed(annaS, "mine")).some((i) => i.kind === "review" && i.entity?.id === t.id)).toBe(true);
    expect((await feed.decisionsFeed(ownerS, "mine")).some((i) => i.kind === "review" && i.entity?.id === t.id)).toBe(false);
    const before = await feed.decisionsCount(annaS);
    await expect(acts.runTaskAction(annaS, t.id, "return", { comment: "" })).rejects.toThrow(/Напишите/);
    expect(await acts.runTaskAction(annaS, t.id, "accept")).toBe("Принято ✓");
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.reviewState).toBe("accepted");
    expect(row.status).toBe("done");
    expect(await feed.decisionsCount(annaS)).toBe(before - 1);
    expect((await notes(ivan.id)).some((n) => n.kind === "review_done" && n.entityId === t.id)).toBe(true);
    const audit = await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityId, t.id), eq(S().auditLog.entityType, "task")));
    expect(audit.every((a) => a.actorId === anna.id)).toBe(true);
  });
});

describe("«Решения» v1 (1C.2)", () => {
  it("outbox: unassigned «К отправке» is in «Ждут меня» of owner/manager, not of staff; the badge counts it", async () => {
    const [c] = await D().insert(S().contacts).values({ name: "Jānis", phone: "+37120000001", businesses: ["polar"] }).returning();
    const [t] = await D().insert(S().tasks).values({ title: "Подтверждение записи", contactId: c.id, business: "polar", draft: "Sveiki!", channel: "whatsapp", kind: "outbox" }).returning();
    const ownerS = await auth.sessionFromUser(owner), ivanS = await auth.sessionFromUser(ivan);
    const items = await feed.decisionsFeed(ownerS, "mine", { kind: "outbox" });
    const it0 = items.find((i) => i.entity?.id === t.id)!;
    expect(it0.outbox).toMatchObject({ draft: "Sveiki!", phone: "+37120000001", name: "Jānis" });
    expect((await feed.decisionsFeed(ivanS, "mine")).some((i) => i.entity?.id === t.id)).toBe(false);
    const n0 = await feed.decisionsCount(ownerS);
    const { markTaskSent } = await import("@/lib/crm/manual");
    await markTaskSent(t.id, { text: "Sveiki!", actor: "Глеб", authorId: owner.id });
    expect(await feed.decisionsCount(ownerS)).toBe(n0 - 1);
    expect((await feed.decisionsFeed(ownerS, "resolved")).some((i) => i.entity?.id === t.id)).toBe(true);
  });

  it("reply from «Решения» becomes a comment in the object and the item leaves «Ждут меня»", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Шторы Siliņa", createdBy: owner.id, assigneeId: anna.id }).returning();
    await acts.addComment(await auth.sessionFromUser(owner), { type: "task", id: t.id }, "@Анна когда замер?", { mentions: [anna.id] });
    const annaS = await auth.sessionFromUser(anna);
    const item = (await feed.decisionsFeed(annaS, "mentions")).find((i) => i.entity?.id === t.id)!;
    expect(item.kind).toBe("mention");
    expect(await acts.runNotificationAction(annaS, item.notificationId!, "reply", { text: "Завтра в 10" })).toBe("Комментарий добавлен");
    const cs = await D().select().from(S().comments).where(eq(S().comments.entityId, t.id));
    const reply = cs.find((c) => c.body === "Завтра в 10")!;
    expect(reply.authorId).toBe(anna.id);
    expect(reply.parentId).toBe(cs.find((c) => c.body.startsWith("@Анна"))!.id);
    expect((await feed.decisionsFeed(annaS, "mine")).some((i) => i.notificationId === item.notificationId)).toBe(false);
    // The author of the mention is notified about the reply (watcher), the replier is not.
    expect((await notes(owner.id)).some((n) => n.kind === "commented" && n.entityId === t.id)).toBe(true);
  });

  it("someone else's notification cannot be acted on", async () => {
    const [n] = await notes(anna.id);
    await expect(acts.runNotificationAction(await auth.sessionFromUser(ivan), n.id, "seen")).rejects.toThrow(/не найдено/);
  });
});

describe("Telegram delivery policy (1C.4)", () => {
  const at = (hhmm: string) => new Date(`2026-11-16T${hhmm}:00+02:00`); // Riga winter time

  it("quiet hours cross midnight; important mode skips comments; hourly defers", () => {
    const q = { from: "22:00", to: "08:00" };
    expect(tg.inQuietHours(q, at("23:30"))).toBe(true);
    expect(tg.inQuietHours(q, at("07:59"))).toBe(true);
    expect(tg.inQuietHours(q, at("08:00"))).toBe(false);
    expect(tg.deliveryDecision({ notifyMode: "important", quietHours: null }, "commented", at("12:00"))).toBe("skip");
    expect(tg.deliveryDecision({ notifyMode: "important", quietHours: null }, "mentioned", at("12:00"))).toBe("send");
    expect(tg.deliveryDecision({ notifyMode: "hourly", quietHours: null }, "mentioned", at("12:00"))).toBe("defer");
    expect(tg.deliveryDecision({ notifyMode: "instant", quietHours: q }, "assigned", at("23:00"))).toBe("defer");
  });

  it("delivers once with buttons carrying only the id; no chat / no token are honest results", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Доставка", createdBy: owner.id, assigneeId: anna.id }).returning();
    const [id] = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, title: t.title, to: anna.id, actorId: owner.id }));
    expect(await tg.deliverTelegram(id)).toBe("sent");
    expect(await tg.deliverTelegram(id)).toBe("already");
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe("200");
    const kb = sent[0].keyboard as { text: string; callback_data?: string }[][];
    expect(kb[0].map((b) => b.callback_data)).toEqual([`n:${id}:done`, `n:${id}:tomorrow`, undefined]);
    // «Открыть» is a URL button on a public https APP_URL (on localhost the link goes into the text).
    expect((kb[0][2] as { url?: string }).url).toBe(`https://polar.example.com/tasks?task=${t.id}`);
    const [row] = await D().select().from(S().notifications).where(eq(S().notifications.id, id));
    expect(row.tgMessageId).toBe("1001");
    const [id2] = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, title: "x", to: ivan.id, actorId: owner.id }));
    expect(await tg.deliverTelegram(id2)).toBe("no_chat");
    tg.setTelegramTransport(null);
    const [id3] = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, title: "y", to: owner.id, actorId: anna.id }));
    expect(await tg.deliverTelegram(id3)).toBe("not_configured");
    tg.setTelegramTransport(fake);
  });

  it("held back in quiet hours, sent by flushDeferred after; hourly users get one digest", async () => {
    // Deterministic: the clock is a fixed autumn evening (21:00 UTC = 23:00 Riga), whatever hour the suite runs at.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-10T21:00:00Z"));
    try { await quietHoursCase(); } finally { vi.useRealTimers(); }
  });
  async function quietHoursCase() {
    await D().update(S().users).set({ quietHours: { from: "22:00", to: "08:00" } }).where(eq(S().users.id, anna.id));
    const [t] = await D().insert(S().tasks).values({ title: "Ночная", createdBy: owner.id, assigneeId: anna.id }).returning();
    const [id] = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, title: t.title, to: anna.id, actorId: owner.id }));
    const night = new Date("2026-11-10T21:30:00Z"); // 23:30 Riga
    expect(await tg.deliverTelegram(id, night)).toBe("deferred");
    const morning = new Date("2026-11-11T07:00:00Z"); // 09:00 Riga
    const r = await tg.flushDeferred(morning);
    expect(r.sent).toBeGreaterThanOrEqual(1);
    expect(sent.some((m) => m.chatId === "200" && m.html.includes("Ночная"))).toBe(true);
    vi.useRealTimers(); // the digest below compares with database time (created_at defaults to now()), which is not faked
    await D().update(S().users).set({ quietHours: null, notifyMode: "hourly" }).where(eq(S().users.id, owner.id));
    sent.length = 0;
    for (const title of ["A1", "A2"]) {
      const [x] = await D().insert(S().tasks).values({ title, createdBy: anna.id, assigneeId: owner.id }).returning();
      await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: x.id, title, to: owner.id, actorId: anna.id }));
    }
    const d = await tg.flushDeferred(new Date(Date.now() + 2 * 3600_000));
    expect(d.digests).toBe(1);
    expect(sent.filter((m) => m.chatId === "100")).toHaveLength(1);
    expect(sent[0].html).toMatch(/За час: \d+/);
    await D().update(S().users).set({ notifyMode: "instant" }).where(eq(S().users.id, owner.id));
  }
});

describe("team (1C.5)", () => {
  it("«Добавить человека» with 3 fields: login from the name, role from the job, invitation text", async () => {
    const r = await team.createUser({ name: "Марта Озола", job: "admin", businesses: ["polar"] });
    expect(r.user.email).toBe("marta.ozola@team");
    expect(r.user.role).toBe("manager");
    expect(r.user.businesses).toEqual(["polar"]);
    expect(r.invite).toContain("https://polar.example.com/login");
    expect(r.invite).toContain(r.tempPassword);
    const m = await team.createUser({ name: "Марта Озола", job: "master", businesses: ["homestory"] });
    expect(m.user.email).toBe("marta.ozola2@team");
    expect(m.user.role).toBe("staff");
  });

  it("deactivation (D-54, пакет «Команда»): вход закрыт, дела сами не переезжают; владельцу приходит карточка, с handover.to дела передаются", async () => {
    const r = await team.createUser({ name: "Пётр", job: "master", email: "petr@local" });
    const [a] = await D().insert(S().tasks).values({ title: "Монтаж", assigneeId: r.user.id, createdBy: anna.id }).returning();
    const [b] = await D().insert(S().tasks).values({ title: "Закрытая", assigneeId: r.user.id, status: "done" }).returning();
    const u = await team.updateUser(r.user.id, { active: false }, owner.id);
    expect(u.handedOver).toBe(0);
    expect(await auth.verifyLogin("petr@local", r.tempPassword)).toBeNull();
    const [ta] = await D().select().from(S().tasks).where(eq(S().tasks.id, a.id));
    expect(ta.assigneeId).toBe(r.user.id);
    const card = (await notes(owner.id)).filter((n) => n.kind === "team_handover");
    expect(card).toHaveLength(1);
    // Карточка передачи ждёт решения владельца: она в «Ждут меня».
    expect((await feed.decisionsFeed(await auth.sessionFromUser(owner), "mine")).some((i) => i.notificationId === card[0].id)).toBe(true);
    const r2 = await team.createUser({ name: "Маша", job: "master", email: "masha@local" });
    const [c] = await D().insert(S().tasks).values({ title: "Шов", assigneeId: r2.user.id }).returning();
    const u2 = await team.updateUser(r2.user.id, { active: false, handover: { to: owner.id } }, owner.id);
    expect(u2.handedOver).toBe(1);
    const [tc] = await D().select().from(S().tasks).where(eq(S().tasks.id, c.id));
    expect(tc.assigneeId).toBe(owner.id);
    const [tb] = await D().select().from(S().tasks).where(eq(S().tasks.id, b.id));
    expect(tb.assigneeId).toBe(r.user.id);
  });
});
