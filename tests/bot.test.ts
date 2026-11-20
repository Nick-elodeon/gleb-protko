/**
 * Wave 1C: Telegram link by one-time code, buttons under notifications (→ task service with can() and audit),
 * a reply to a notification becomes a comment. The transport is a fake: no network, no token needed.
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
let link: typeof import("@/lib/notify/link");
let bot: typeof import("@/lib/bot");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;

type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, anna: U, ivan: U;
const sent: { chatId: string; html: string; keyboard?: unknown }[] = [];
const answers: { id: string; text?: string }[] = [];
const cleared: number[] = [];
const fake = {
  send: async (chatId: string, html: string, keyboard?: unknown) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async (id: string, text?: string) => { answers.push({ id, text }); },
  clearKeyboard: async (_c: string, m: number) => { cleared.push(m); },
};
let upd = 0, mid = 5000;
const msg = (chat: number, text: string, replyTo?: number) => bot.handleUpdate({ update_id: ++upd, message: { message_id: upd, chat: { id: chat }, text, ...(replyTo ? { reply_to_message: { message_id: replyTo } } : {}) } });
const press = (chat: number, data: string, messageId = 1) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: chat }, message: { chat: { id: chat, type: "private" }, message_id: messageId } } });
const lastAnswer = () => answers[answers.length - 1]?.text;

async function mkUser(email: string, name: string, role: "owner" | "manager" | "staff", job: string) {
  const [u] = await D().insert(S().users).values({ email, name, role, job: job as never, passwordHash: "x" }).returning();
  return u;
}
async function assignAndDeliver(taskTitle: string, to: U, by: U, extra: Partial<typeof import("@/lib/db").schema.tasks.$inferInsert> = {}) {
  const [t] = await D().insert(S().tasks).values({ title: taskTitle, createdBy: by.id, assigneeId: to.id, ...extra }).returning();
  const [id] = await mut.withTx((tx) => fan.fanoutAssigned(tx, { taskId: t.id, taskNumber: t.number, title: t.title, to: to.id, actorId: by.id }));
  expect(await tg.deliverTelegram(id)).toBe("sent");
  const [n] = await D().select().from(S().notifications).where(eq(S().notifications.id, id));
  return { t, n };
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  mut = await import("@/lib/mutate");
  fan = await import("@/lib/notify/fanout");
  tg = await import("@/lib/notify/telegram");
  link = await import("@/lib/notify/link");
  bot = await import("@/lib/bot");
  auth = await import("@/lib/auth");
  owner = await mkUser("gleb@local", "Глеб", "owner", "owner");
  anna = await mkUser("anna@local", "Анна", "manager", "manager");
  ivan = await mkUser("ivan@local", "Иван", "staff", "master");
  tg.setTelegramTransport(fake);
});
beforeEach(() => { sent.length = 0; answers.length = 0; cleared.length = 0; });

describe("link by one-time code (1C.3)", () => {
  it("a chat without a link gets only the hint", async () => {
    await msg(4242, "/start");
    expect(sent).toHaveLength(1);
    expect(sent[0].html).toContain("Привязать Telegram");
    await msg(4242, "сколько записей?");
    expect(sent).toHaveLength(1); // nothing else, no assistant
  });

  it("/start <code> links the chat; the code is one-time", async () => {
    const { code } = await link.createLinkCode(anna.id);
    await msg(2001, `/start ${code}`);
    expect(sent[0].html).toContain("Telegram привязан");
    const [u] = await D().select().from(S().users).where(eq(S().users.id, anna.id));
    expect(u.telegramChatId).toBe("2001");
    expect(u.telegramLinkCode).toBeNull();
    await msg(2002, `/start ${code}`);
    expect(sent[1].html).toContain("не найден или уже использован");
    const audit = await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityType, "user"), eq(S().auditLog.entityId, anna.id)));
    expect(audit.length).toBeGreaterThan(0);
  });

  it("an expired code does not link", async () => {
    const { code } = await link.createLinkCode(ivan.id, new Date(Date.now() - 11 * 60_000));
    await msg(3001, `/start ${code}`);
    expect(sent[0].html).toContain("Код истёк");
    const [u] = await D().select().from(S().users).where(eq(S().users.id, ivan.id));
    expect(u.telegramChatId).toBeNull();
    expect(await link.consumeLinkCode(code, "3001")).toEqual({ status: "unknown" });
    // Link Ivan for the next tests.
    const fresh = await link.createLinkCode(ivan.id);
    expect((await link.consumeLinkCode(fresh.code, "3001")).status).toBe("ok");
  });

  it("one chat belongs to one user: linking it again takes it from the previous one", async () => {
    const { code } = await link.createLinkCode(owner.id);
    await link.consumeLinkCode(code, "9999");
    const again = await link.createLinkCode(anna.id);
    expect((await link.consumeLinkCode(again.code, "9999")).status).toBe("ok");
    const [o] = await D().select().from(S().users).where(eq(S().users.id, owner.id));
    expect(o.telegramChatId).toBeNull();
    // Restore: Anna 2001, owner 1001.
    await link.consumeLinkCode((await link.createLinkCode(anna.id)).code, "2001");
    await link.consumeLinkCode((await link.createLinkCode(owner.id)).code, "1001");
  });
});

describe("buttons under notifications (1C.4)", () => {
  it("«Готово» closes the task through the task service, audit actor = the user, keyboard removed", async () => {
    const { t, n } = await assignAndDeliver("Позвонить Иванову", anna, owner);
    await press(2001, `n:${n.id}:done`, Number(n.tgMessageId));
    expect(lastAnswer()).toBe("Готово ✓");
    expect(cleared).toContain(Number(n.tgMessageId));
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.status).toBe("done");
    const [a] = await D().select().from(S().auditLog).where(and(eq(S().auditLog.entityId, t.id), eq(S().auditLog.action, "status")));
    expect(a).toMatchObject({ actorKind: "user", actorId: anna.id });
    const [nn] = await D().select().from(S().notifications).where(eq(S().notifications.id, n.id));
    expect(nn.resolvedAt).not.toBeNull();
  });

  it("«Завтра» moves the due date with an audit row", async () => {
    // The product rule is «tomorrow 09:00 Riga»: after 20:00 in Riga that is less than 12 h away, so the clock is pinned (Date only,
    // timers and the database keep running) at 12:00 Riga and the test no longer depends on the time of day it runs.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-10T10:00:00Z"));
      const due = new Date(Date.now() + 3600_000);
      const { t, n } = await assignAndDeliver("Отправить КП", anna, owner, { dueAt: due });
      await press(2001, `n:${n.id}:tomorrow`);
      expect(lastAnswer()).toBe("Перенесено на завтра");
      const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
      expect(row.dueAt!.getTime()).toBeGreaterThan(due.getTime() + 12 * 3600_000);
      expect(row.dueAt!.toISOString()).toBe("2026-11-11T10:00:00.000Z");
      const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, t.id));
      expect(audit.some((x) => x.actorId === anna.id && "dueAt" in x.changes)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("can() on press: staff whose task was reassigned meanwhile cannot close it", async () => {
    const { t, n } = await assignAndDeliver("Чужая теперь", ivan, owner);
    await D().update(S().tasks).set({ assigneeId: anna.id, createdBy: anna.id }).where(eq(S().tasks.id, t.id));
    await press(3001, `n:${n.id}:done`);
    expect(lastAnswer()).toMatch(/Нет доступа|недоступна/);
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.status).toBe("todo");
  });

  it("a button of someone else's notification does nothing", async () => {
    const { t, n } = await assignAndDeliver("Только Анне", anna, owner);
    await press(3001, `n:${n.id}:done`);
    expect(lastAnswer()).toMatch(/не найдено/);
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.status).toBe("todo");
  });

  it("an unlinked chat pressing a button gets the hint", async () => {
    await press(8888, "n:00000000-0000-0000-0000-000000000000:done");
    expect(lastAnswer()).toMatch(/Привяжите/);
  });

  it("review: «Принять» from Telegram; «Вернуть» asks for a reply, the reply returns the task with the comment", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Пошив штор", createdBy: anna.id, assigneeId: ivan.id, needsReview: true, reviewState: "requested", status: "waiting" }).returning();
    const [id] = await mut.withTx((tx) => fan.fanoutReviewRequested(tx, { taskId: t.id, title: t.title, createdBy: anna.id, actorId: ivan.id }));
    await tg.deliverTelegram(id);
    const kb = sent[0].keyboard as { callback_data?: string }[][];
    expect(kb[0].map((b) => b.callback_data).filter(Boolean)).toEqual([`n:${id}:accept`, `n:${id}:return`]);
    await press(2001, `n:${id}:return`);
    expect(sent.at(-1)!.html).toContain("ответом на уведомление");
    const [n] = await D().select().from(S().notifications).where(eq(S().notifications.id, id));
    await msg(2001, "Подшить край на 2 см", Number(n.tgMessageId));
    const [row] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(row.reviewState).toBe("returned");
    expect(row.status).toBe("in_progress");
    const cs = await D().select().from(S().comments).where(eq(S().comments.entityId, t.id));
    expect(cs.some((c) => c.body.includes("Подшить край на 2 см") && c.authorId === anna.id)).toBe(true);
  });
});

describe("reply to a notification = comment (1C.4)", () => {
  it("a text reply to a mention becomes a comment in the object, visible to watchers", async () => {
    const [t] = await D().insert(S().tasks).values({ title: "Замер Ofuro", createdBy: owner.id, assigneeId: anna.id }).returning();
    const { addComment } = await import("@/lib/decisions/actions");
    await addComment(await auth.sessionFromUser(owner), { type: "task", id: t.id }, "@Анна проверь ширину", { mentions: [anna.id] });
    await new Promise((r) => setTimeout(r, 50)); // delivery after commit is fire-and-forget
    const [n] = await D().select().from(S().notifications).where(and(eq(S().notifications.userId, anna.id), eq(S().notifications.entityId, t.id), eq(S().notifications.kind, "mentioned")));
    expect(n.tgMessageId).not.toBeNull();
    sent.length = 0;
    await msg(2001, "Ширина 2,4 м", Number(n.tgMessageId));
    expect(sent.some((m) => m.chatId === "2001" && m.html.includes("Комментарий добавлен"))).toBe(true);
    const cs = await D().select().from(S().comments).where(eq(S().comments.entityId, t.id));
    const reply = cs.find((c) => c.body === "Ширина 2,4 м")!;
    expect(reply.authorId).toBe(anna.id);
    const audit = await D().select().from(S().auditLog).where(eq(S().auditLog.entityId, reply.id));
    expect(audit[0]).toMatchObject({ actorKind: "user", actorId: anna.id, action: "create" });
    // The owner (watcher via the mention author subscription) gets it in Telegram.
    await new Promise((r) => setTimeout(r, 50));
    expect(sent.some((m) => m.chatId === "1001" && m.html.includes("Ширина 2,4 м"))).toBe(true);
  });

  it("a reply to a non-notification message falls through to the normal bot (staff get the short help)", async () => {
    await msg(3001, "привет", 1);
    expect(sent.at(-1)!.html).toContain("Сюда приходят ваши назначения");
  });
});
