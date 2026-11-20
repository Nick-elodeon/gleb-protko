/**
 * Wave 2D «Telegram-пульт»: quick add by text and voice, photo/document → «К чему?» → attachment, approval buttons
 * (client texts and money are «Открыть» only), digests 08:00/19:00, vacation draft, failure alerts. The transport, the file
 * source and the services of 2B/2C (ports) are fakes: no network, no bot token needed. Every action goes through can()
 * and leaves an audit row (the services write it).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));
vi.mock("@/lib/assistant", async (orig) => ({ ...(await orig<typeof import("@/lib/assistant")>()), runAssistant: vi.fn(async () => "ответ ассистента") }));

let dbm: typeof import("@/lib/db");
let mut: typeof import("@/lib/mutate");
let tg: typeof import("@/lib/notify/telegram");
let link: typeof import("@/lib/notify/link");
let bot: typeof import("@/lib/bot");
let pult: typeof import("@/lib/tgpult");
let ports: typeof import("@/lib/tgpult/ports");
let tasks: typeof import("@/lib/crm/tasks");
let envm: typeof import("@/lib/env");
let tgm: typeof import("@/lib/telegram");
let feed: typeof import("@/lib/decisions/feed");
let auth: typeof import("@/lib/auth");
const D = () => dbm.db();
const S = () => dbm.schema;

type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, anna: U, ivan: U;
type Msg = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string; url?: string }[][] };
const sent: Msg[] = [];
const answers: { id: string; text?: string }[] = [];
const cleared: number[] = [];
let mid = 9000, upd = 0;
const fake = {
  send: async (chatId: string, html: string, keyboard?: Msg["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async (id: string, text?: string) => { answers.push({ id, text }); },
  clearKeyboard: async (_c: string, m: number) => { cleared.push(m); },
};
const msg = (chat: number, m: Record<string, unknown>) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: chat }, ...m } as never });
const say = (chat: number, text: string) => msg(chat, { text });
const press = (chat: number, data: string, messageId = 1) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: chat }, message: { chat: { id: chat, type: "private" }, message_id: messageId } } });
const lastAnswer = () => answers[answers.length - 1]?.text;
const lastSent = (chatId?: string) => [...sent].reverse().find((s) => !chatId || s.chatId === chatId);
const buttons = (m?: Msg) => (m?.keyboard ?? []).flat();
const OWNER = 1001, ANNA = 2001, IVAN = 3001;

async function mkUser(email: string, name: string, role: "owner" | "manager" | "staff", job: string, extra: Partial<U> = {}) {
  const [u] = await D().insert(S().users).values({ email, name, role, job: job as never, passwordHash: "x", ...extra }).returning();
  return u;
}
async function linkChat(u: U, chat: number) {
  expect((await link.consumeLinkCode((await link.createLinkCode(u.id)).code, String(chat))).status).toBe("ok");
}
const mkTask = (title: string, by: U, to: U) => mut.withTx((tx) => tasks.createTask(tx, { title, assigneeId: to.id }, mut.userActor(by.id)));
const audit = (type: string, id: string) => D().select().from(S().auditLog).where(and(eq(S().auditLog.entityType, type), eq(S().auditLog.entityId, id)));

let jpeg: Buffer;
const downloads: string[] = [];
const requests: { url: string; body: string }[] = [];

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  mut = await import("@/lib/mutate");
  tg = await import("@/lib/notify/telegram");
  link = await import("@/lib/notify/link");
  bot = await import("@/lib/bot");
  pult = await import("@/lib/tgpult");
  ports = await import("@/lib/tgpult/ports");
  tasks = await import("@/lib/crm/tasks");
  envm = await import("@/lib/env");
  tgm = await import("@/lib/telegram");
  feed = await import("@/lib/decisions/feed");
  auth = await import("@/lib/auth");
  owner = await mkUser("gleb@local", "Глеб", "owner", "owner");
  anna = await mkUser("anna@local", "Анна", "manager", "manager");
  ivan = await mkUser("ivan@local", "Иван", "staff", "master");
  await linkChat(owner, OWNER); await linkChat(anna, ANNA); await linkChat(ivan, IVAN);
  tg.setTelegramTransport(fake);
  jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: "#88a" } }).jpeg().toBuffer();
  pult.setFileDownloader(async (id) => { downloads.push(id); return { buf: jpeg, path: "photos/x.jpg" }; });
  // Jarvis answers go through the raw Telegram client: record instead of calling the network.
  tgm.setTelegramFetch((async (url: string, init?: { body?: string }) => { requests.push({ url: String(url), body: String(init?.body ?? "") }); return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })); }) as never);
});
beforeEach(() => {
  sent.length = 0; answers.length = 0; cleared.length = 0; downloads.length = 0; requests.length = 0;
  ports.setApprovalsPort(null); ports.setDigestPort(null); ports.setVacationPort(null);
});
afterAll(() => { tg.setTelegramTransport(undefined); pult.setFileDownloader(undefined); });

describe("quick add from the chat (T4)", () => {
  it("«Анне: позвонить Иванову завтра до 12» creates a task, tells the assignee, and can be undone", async () => {
    await say(OWNER, "Анне: позвонить Иванову завтра до 12");
    const mine = lastSent(String(OWNER))!;
    expect(mine.html).toMatch(/Создал <b>T-\d+<\/b> · @Анна · завтра 12:00/);
    const undo = buttons(mine).find((b) => b.text === "Отменить")!;
    expect(undo.callback_data).toMatch(/^tq:[0-9a-f-]{36}:undo$/);
    const id = undo.callback_data!.split(":")[1];
    const [t] = await D().select().from(S().tasks).where(eq(S().tasks.id, id));
    expect(t).toMatchObject({ title: "позвонить Иванову", assigneeId: anna.id, createdBy: owner.id, status: "todo" });
    expect(t.data).toMatchObject({ source: "telegram", via: "text" });
    expect((await audit("task", id)).map((a) => a.action)).toContain("create");
    // Anna got her assignment in her own chat, with the normal buttons.
    const toAnna = sent.find((s) => s.chatId === String(ANNA));
    expect(toAnna?.html).toContain("позвонить Иванову");
    // Undo: cancelled, audited, a second tap is harmless.
    await press(OWNER, undo.callback_data!);
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, id)))[0].status).toBe("cancelled");
    expect((await audit("task", id)).some((a) => a.action === "status")).toBe(true);
    await press(OWNER, undo.callback_data!);
    expect(lastAnswer()).toBe("Уже отменена");
  });

  it("only the author (or the owner) cancels; a stranger cannot even see the task (can)", async () => {
    await say(ANNA, "Анне: проверить склад завтра");
    const id = buttons(lastSent(String(ANNA)))[0].callback_data!.split(":")[1];
    await press(IVAN, `tq:${id}:undo`);
    expect(lastAnswer()).toBe("Нет доступа к этой задаче. Откройте панель или попросите владельца.");
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, id)))[0].status).toBe("todo");
  });

  it("a question stays with the assistant: no task is created", async () => {
    const before = (await D().select().from(S().tasks)).length;
    await say(OWNER, "Сколько записей завтра?");
    expect((await D().select().from(S().tasks)).length).toBe(before);
    expect(requests.some((r) => r.body.includes("ответ ассистента"))).toBe(true);
  });

  it("an employee gets a task for themselves from one line, and the help for anything else", async () => {
    await say(IVAN, "забрать ткань завтра в 10:00");
    const m = lastSent(String(IVAN))!;
    expect(m.html).toMatch(/Создал <b>T-\d+<\/b> · @Иван · завтра 10:00/);
    const id = buttons(m)[0].callback_data!.split(":")[1];
    expect((await D().select().from(S().tasks).where(eq(S().tasks.id, id)))[0]).toMatchObject({ assigneeId: ivan.id, createdBy: ivan.id });
    await say(IVAN, "привет");
    expect(lastSent(String(IVAN))!.html).toContain("Gleb Protko");
  });

  it("without a link nothing is created", async () => {
    const before = (await D().select().from(S().tasks)).length;
    await say(5555, "Анне: позвонить завтра");
    expect((await D().select().from(S().tasks)).length).toBe(before);
  });
});

describe("voice (T4)", () => {
  it("without STT: an honest answer, no download, no task", async () => {
    const before = (await D().select().from(S().tasks)).length;
    await msg(OWNER, { voice: { file_id: "v1", file_size: 1000, mime_type: "audio/ogg" } });
    expect(lastSent(String(OWNER))!.html).toBe("Распознавание голоса не подключено, пришлите текстом.");
    expect(downloads).toHaveLength(0);
    expect((await D().select().from(S().tasks)).length).toBe(before);
    await msg(IVAN, { voice: { file_id: "v2", file_size: 1000 } });
    expect(lastSent(String(IVAN))!.html).toContain("не подключено");
  });

  it("with STT the transcript goes the same way as typed text", async () => {
    const prev = { p: process.env.STT_PROVIDER, k: process.env.OPENAI_API_KEY, f: globalThis.fetch };
    process.env.STT_PROVIDER = "openai"; process.env.OPENAI_API_KEY = "k"; envm.resetEnvCache();
    globalThis.fetch = (async () => new Response(JSON.stringify({ text: "Анне: позвонить Иванову послезавтра" }))) as never;
    try {
      await msg(OWNER, { voice: { file_id: "v3", file_size: 1000, mime_type: "audio/ogg" } });
      const texts = sent.filter((s) => s.chatId === String(OWNER)).map((s) => s.html);
      expect(texts[0]).toContain("🎙");
      expect(texts[1]).toMatch(/Создал <b>T-\d+<\/b> · @Анна · послезавтра/);
      const id = buttons(lastSent(String(OWNER)))[0].callback_data!.split(":")[1];
      expect((await D().select().from(S().tasks).where(eq(S().tasks.id, id)))[0].data).toMatchObject({ source: "telegram", via: "voice" });
    } finally {
      if (prev.p === undefined) delete process.env.STT_PROVIDER; else process.env.STT_PROVIDER = prev.p;
      if (prev.k === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prev.k;
      globalThis.fetch = prev.f; envm.resetEnvCache();
    }
  });
});

describe("photo / document → «К чему?» → attachment (T6)", () => {
  it("an employee's photo: recent objects as buttons, a tap attaches the file privately, audited", async () => {
    const t = await mkTask("Замер у Беловой", ivan, ivan);
    await msg(IVAN, { photo: [{ file_id: "p-small", file_size: 100 }, { file_id: "p-big", file_size: 5000 }], caption: "до начала" });
    const ask = lastSent(String(IVAN))!;
    expect(ask.html).toContain("К чему прикрепить?");
    const target = buttons(ask).find((b) => b.callback_data === `tf:k:${t.id}`);
    expect(target?.text).toContain("Замер у Беловой");
    expect(buttons(ask).map((b) => b.text)).toEqual(expect.arrayContaining(["Поиск", "Отмена"]));
    await press(IVAN, `tf:k:${t.id}`);
    expect(downloads).toEqual(["p-big"]);
    const att = await D().select().from(S().attachments).where(and(eq(S().attachments.entityType, "task"), eq(S().attachments.entityId, t.id)));
    expect(att).toHaveLength(1);
    expect(att[0].label).toBe("до начала");
    const [asset] = await D().select().from(S().assets).where(eq(S().assets.id, att[0].assetId));
    expect(asset).toMatchObject({ visibility: "private", createdBy: ivan.id });
    expect(asset.storageKey).toMatch(/^att\//);
    expect((await audit("attachment", att[0].id)).length).toBeGreaterThan(0);
    expect(lastSent(String(IVAN))!.html).toContain("Прикрепил 1 файл");
    // The files were taken: a second tap attaches nothing.
    await press(IVAN, `tf:k:${t.id}`);
    expect(lastAnswer()).toBe("Файлов нет — пришлите заново");
  });

  it("no rights, no attachment: staff cannot attach to somebody else's task", async () => {
    const foreign = await mkTask("Чужая задача", anna, anna);
    await msg(IVAN, { photo: [{ file_id: "p2", file_size: 100 }] });
    await press(IVAN, `tf:k:${foreign.id}`);
    expect(lastAnswer()).toBe("Нет доступа к этому объекту. Откройте панель или попросите владельца.");
    expect(await D().select().from(S().attachments).where(eq(S().attachments.entityId, foreign.id))).toHaveLength(0);
    await press(IVAN, "tf:x");
  });

  it("an album is one question and all its files go to the object; a document of any type works", async () => {
    const t = await mkTask("Альбом", ivan, ivan);
    await msg(IVAN, { photo: [{ file_id: "a1", file_size: 100 }], media_group_id: "g1" });
    await msg(IVAN, { photo: [{ file_id: "a2", file_size: 100 }], media_group_id: "g1" });
    expect(sent.filter((s) => s.chatId === String(IVAN) && s.html.includes("К чему"))).toHaveLength(1);
    await press(IVAN, `tf:k:${t.id}`);
    expect(downloads).toEqual(["a1", "a2"]);
    expect(await D().select().from(S().attachments).where(eq(S().attachments.entityId, t.id))).toHaveLength(2);
    // The owner's PDF is not content: it asks the same question.
    sent.length = 0;
    await msg(OWNER, { document: { file_id: "d1", file_size: 100, file_name: "scheme.pdf", mime_type: "application/pdf" } });
    expect(lastSent(String(OWNER))!.html).toContain("К чему прикрепить?");
    await press(OWNER, "tf:x");
  });

  it("search: the next text is the phrase; «Отмена» drops the files", async () => {
    await mkTask("Монтаж карниза Ольховская", ivan, ivan);
    await msg(IVAN, { photo: [{ file_id: "s1", file_size: 100 }] });
    await press(IVAN, "tf:s");
    await say(IVAN, "карниза");
    const found = lastSent(String(IVAN))!;
    expect(buttons(found).some((b) => /Монтаж карниза/.test(b.text))).toBe(true);
    await press(IVAN, "tf:x");
    expect(lastAnswer()).toBe("Отменил");
    await press(IVAN, "tf:x");
  });

  it("the owner's photo goes to the pool: the bot has no format buttons (the format is chosen on the site)", async () => {
    // Owner decision: the bot only collects materials, the format is chosen on the site: there is no keyboard of formats
    expect((bot as Record<string, unknown>).formatKeyboard).toBeUndefined();
  });
});

describe("approvals in Telegram (T3 in the chat; client texts and money only «Открыть»)", () => {
  type A = import("@/lib/tgpult/ports").ApprovalView;
  const items = new Map<string, A>();
  const decided: { id: string; decision: string; by: string }[] = [];
  const mk = (id: string, over: Partial<A> = {}): A => { const a = { id, kind: "post.publish", title: `Пост ${id}`, amountCents: null, authorId: anna.id, business: null, status: "pending", ...over } as A; items.set(id, a); return a; };
  beforeEach(() => {
    items.clear(); decided.length = 0;
    ports.setApprovalsPort({
      get: async (id) => items.get(id) ?? null,
      decide: async (s, id, decision) => { decided.push({ id, decision, by: s.userId }); items.get(id)!.status = decision === "approve" ? "approved" : "rejected"; return decision === "approve" ? "Одобрено" : "Отклонено"; },
      listGreen: async () => [...items.values()].filter((a) => a.status === "pending"),
      batchApprove: async (_s, ids) => { ids.forEach((i) => { items.get(i)!.status = "approved"; }); return { approved: ids.length, skipped: 0, batchKey: "11111111-1111-1111-1111-111111111111" }; },
      undoBatch: async () => 2,
    });
  });

  it("a safe approval: «Да / Нет / Комментарий / Открыть»; «Да» decides through the service as the owner via telegram", async () => {
    mk("p1");
    expect(await pult.deliverApproval("p1", [owner.id])).toBe(1);
    const m = lastSent(String(OWNER))!;
    expect(buttons(m).map((b) => b.callback_data ?? "url")).toEqual(["appr:p1:ok", "appr:p1:no", "appr:p1:cm", "url"]);
    await press(OWNER, "appr:p1:ok");
    expect(decided).toEqual([{ id: "p1", decision: "approve", by: owner.id }]);
    expect(lastAnswer()).toBe("Одобрено");
    await press(OWNER, "appr:p1:ok");
    expect(decided).toHaveLength(1);
    expect(lastAnswer()).toBe("Это уже решено");
  });

  it("the buttons of 2B's own notification (n:<id>:ok|no) take the same path", async () => {
    mk("n1"); mk("n2", { kind: "quote.send", amountCents: 900 });
    const { notify } = await import("@/lib/notify");
    const actions = [{ key: "ok", label: "Одобрить" }, { key: "no", label: "Отклонить" }, { key: "open", label: "Открыть" }];
    const [nid] = await mut.withTx((tx) => notify(tx, { to: owner.id, kind: "approval_requested", entity: { type: "approval", id: "n1" }, title: "Нужно решение: n1", actions, dedupeKey: "t:n1" }));
    const [nid2] = await mut.withTx((tx) => notify(tx, { to: owner.id, kind: "approval_requested", entity: { type: "approval", id: "n2" }, title: "Нужно решение: n2", actions, dedupeKey: "t:n2" }));
    await press(OWNER, `n:${nid}:ok`);
    expect(decided).toEqual([{ id: "n1", decision: "approve", by: owner.id }]);
    await press(OWNER, `n:${nid2}:ok`);
    expect(decided).toHaveLength(1);
    // D11 (W3): money within the limit needs a PIN; without one the button leads to the panel and says so (nothing is decided silently).
    expect(lastAnswer()).toMatch(/^Чтобы подтверждать деньги в Telegram, задайте PIN/);
    // Somebody else's notification is not theirs to press.
    await press(ANNA, `n:${nid}:ok`);
    expect(lastAnswer()).toBe("Сообщение не найдено");
  });

  it("«Отклонить» rejects", async () => {
    mk("p2");
    await press(OWNER, "appr:p2:no");
    expect(decided).toEqual([{ id: "p2", decision: "reject", by: owner.id }]);
  });

  it("a client text or money: only «Открыть»; a forged «ok» changes nothing", async () => {
    mk("q1", { kind: "quote.send", amountCents: 250000, title: "КП №12" });
    mk("m1", { kind: "campaign.send", title: "Рассылка" });
    await pult.deliverApproval("q1", [owner.id]);
    // 2500 € is above the chat limit (300 €): «Открыть в панели» only.
    expect(buttons(lastSent(String(OWNER))).map((b) => b.text)).toEqual(["Открыть в панели"]);
    await press(OWNER, "appr:q1:ok");
    expect(lastAnswer()).toBe("Сумма 2500 € выше лимита 300 €: подтвердите в панели.");
    await press(OWNER, "appr:m1:ok");
    expect(lastAnswer()).toBe("Текст клиенту и деньги — только в панели");
    expect(decided).toHaveLength(0);
  });

  it("nobody approves their own request; a manager without the right cannot decide (can)", async () => {
    mk("own", { authorId: owner.id });
    await press(OWNER, "appr:own:ok");
    expect(lastAnswer()).toBe("Нет прав решать это");
    mk("p3");
    await press(ANNA, "appr:p3:ok");
    expect(lastAnswer()).toBe("Нет прав решать это");
    expect(decided).toHaveLength(0);
    // Somebody who cannot decide gets «Открыть» only in the message itself.
    await pult.deliverApproval("p3", [anna.id]);
    expect(buttons(lastSent(String(ANNA))).map((b) => b.text)).toEqual(["Открыть"]);
  });

  it("an unlinked chat and a missing service get an honest answer", async () => {
    mk("p4");
    await press(7777, "appr:p4:ok");
    expect(lastAnswer()).toBe("Привяжите Telegram: Настройки → Профиль → «Привязать Telegram»");
    ports.setApprovalsPort(null);
    await press(OWNER, "appr:p4:ok");
    expect(lastAnswer()).toBe("Решения пока не подключены");
  });

  it("«Утвердить зелёные»: the list first, then one batch without client texts and money; the batch can be undone", async () => {
    mk("g1"); mk("g2"); mk("g3", { kind: "quote.send", amountCents: 5000 });
    await press(OWNER, "apprg:ask");
    const ask = lastSent(String(OWNER))!;
    expect(ask.html).toContain("Утвердить зелёные: 2");
    expect(ask.html).not.toContain("g3");
    await press(OWNER, "apprg:go");
    expect(items.get("g1")!.status).toBe("approved");
    expect(items.get("g3")!.status).toBe("pending");
    const done = lastSent(String(OWNER))!;
    expect(done.html).toContain("Утверждено 2");
    const undo = buttons(done)[0];
    expect(undo.callback_data).toBe("apprg:undo:11111111-1111-1111-1111-111111111111");
    expect(undo.callback_data!.length).toBeLessThanOrEqual(64);
    await press(OWNER, undo.callback_data!);
    expect(lastAnswer()).toBe("Отменено: 2");
  });
});

describe("digests 08:00 / 19:00 (T2: the numbers are the panel's)", () => {
  // Monday 16 Nov 2026: 08:05 and 19:05 Riga = 06:05 / 17:05 UTC.
  const MORNING = new Date("2026-11-16T06:05:00Z"), EVENING = new Date("2026-11-16T17:05:00Z"), NIGHT = new Date("2026-11-16T10:00:00Z");

  it("without the digest service nothing is sent (no invented numbers)", async () => {
    expect(await pult.botTick(MORNING)).toEqual({ daily: 0, evening: 0, closeDay: 0 });
    expect(sent).toHaveLength(0);
  });

  it("the owner's morning digest: ≤10 lines, «Решения (N)» equals the panel badge, sent once a day", async () => {
    await mkTask("Горит 1", anna, owner);
    const s = await auth.sessionFromUser(owner);
    const badge = await feed.decisionsCount(s);
    ports.setDigestPort({ build: async () => ({ lines: Array.from({ length: 14 }, (_, i) => `Факт ${i + 1}`) }) });
    ports.setApprovalsPort({ get: async () => null, decide: async () => "", listGreen: async () => [1, 2, 3].map((i) => ({ id: `g${i}`, kind: "post.publish", title: "x", amountCents: null, authorId: anna.id, business: null, status: "pending" })), batchApprove: async () => ({ approved: 0, skipped: 0 }) });
    expect((await pult.botTick(MORNING)).daily).toBe(1);
    const m = sent.filter((x) => x.chatId === String(OWNER))[0];
    expect(m.html.split("\n").length).toBeLessThanOrEqual(10);
    expect(m.html).toContain("Утро");
    const labels = buttons(m).map((b) => b.text);
    if (badge > 0) expect(labels).toContain(`Решения (${badge})`);
    expect(labels).toContain("Утвердить зелёные (3)");
    // Other employees get no morning digest, and a second tick sends nothing.
    expect(sent.filter((x) => x.chatId !== String(OWNER))).toHaveLength(0);
    sent.length = 0;
    expect(await pult.botTick(new Date(MORNING.getTime() + 600_000))).toEqual({ daily: 0, evening: 0, closeDay: 0 });
    expect(sent).toHaveLength(0);
  });

  it("«Решения (N)» opens the top of the queue in the chat", async () => {
    await press(OWNER, "dg:dec");
    expect(lastSent(String(OWNER))!.html).toMatch(/Ждут вас|Ждущих решений нет/);
  });

  it("the evening: the owner's summary, «Закрыть день» to employees; nothing in the middle of the day", async () => {
    ports.setDigestPort({ build: async (kind) => ({ lines: [`Итог (${kind})`] }) });
    expect(await pult.botTick(NIGHT)).toEqual({ daily: 0, evening: 0, closeDay: 0 });
    expect(await pult.botTick(EVENING)).toEqual({ daily: 0, evening: 1, closeDay: 2 });
    expect(sent.find((x) => x.chatId === String(OWNER))!.html).toContain("Вечер");
    const toIvan = sent.find((x) => x.chatId === String(IVAN))!;
    expect(toIvan.html).toContain("Пора закрывать день");
    expect(buttons(toIvan)[0]).toMatchObject({ text: "Закрыть день", url: "https://polar.example.com/?close=day" });
    sent.length = 0;
    expect(await pult.botTick(new Date(EVENING.getTime() + 600_000))).toEqual({ daily: 0, evening: 0, closeDay: 0 });
  });

  it("quiet hours hold the message back until they are over", async () => {
    await D().update(S().users).set({ quietHours: { from: "22:00", to: "08:30" } }).where(eq(S().users.id, owner.id));
    ports.setDigestPort({ build: async () => ({ lines: ["Факт"] }) });
    const day = new Date("2026-11-17T06:05:00Z"); // Tue 08:05
    expect((await pult.botTick(day)).daily).toBe(0);
    expect((await pult.botTick(new Date("2026-11-17T06:40:00Z"))).daily).toBe(1); // 08:40
    await D().update(S().users).set({ quietHours: null }).where(eq(S().users.id, owner.id));
  });
});

describe("«Отпуск…» → a draft of the pause / delegate", () => {
  const applied: unknown[] = [];
  it("a draft with «Подтвердить», nothing changes before it; without the service it says so", async () => {
    await say(OWNER, "Отпуск с 20 по 27, Анна до 100 €");
    const m = lastSent(String(OWNER))!;
    expect(m.html).toContain("Анна до 100 €");
    expect(buttons(m).map((b) => b.callback_data)).toEqual(["vac:ok", "vac:edit", "vac:no"]);
    await press(OWNER, "vac:ok");
    expect(lastAnswer()).toBe("Пауза и делегат пока не подключены");
  });

  it("confirm applies the draft once through the service", async () => {
    ports.setVacationPort({ apply: async (s, d) => { applied.push({ by: s.userId, d }); return "Делегат назначен"; } });
    await press(OWNER, "vac:ok");
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ by: owner.id, d: { delegateId: anna.id, limitCents: 10000, pauseOutbound: false } });
    expect(lastSent(String(OWNER))!.html).toContain("Делегат назначен");
    await press(OWNER, "vac:ok");
    expect(applied).toHaveLength(1);
    expect(lastAnswer()).toBe("Черновик устарел: напишите заново");
  });

  it("«Изменить» takes the next text as the new draft", async () => {
    await say(OWNER, "Отпуск с 1 по 5 декабря, Игорь");
    await press(OWNER, "vac:edit");
    await say(OWNER, "с 2 по 6 декабря, Анна до 50 €");
    const m = lastSent(String(OWNER))!;
    expect(m.html).toContain("02.12–06.12");
    expect(m.html).toContain("Анна до 50 €");
    await press(OWNER, "vac:no");
  });

  it("only the owner may pause or delegate (can)", async () => {
    await say(ANNA, "Отпуск с 20 по 27, Иван до 100 €");
    expect(lastSent(String(ANNA))!.html).toContain("доступны владельцу");
    await say(OWNER, "Отпуск когда-нибудь");
    expect(lastSent(String(OWNER))!.html).toContain("Не нашёл даты");
  });
});

describe("failures of automation reach the owner", () => {
  it("[Сделать вручную] [Открыть]: one alert per key, the button takes it over (audited), a second tap is harmless", async () => {
    const t = await mkTask("Сломанный процесс", owner, anna);
    const ids = await pult.alertFailure({ title: "Процесс «Напоминание о долге» упал", body: "Нет номера клиента", entity: { type: "task", id: t.id }, dedupeKey: "run:1" });
    expect(ids).toHaveLength(1);
    expect(await pult.alertFailure({ title: "Процесс «Напоминание о долге» упал", entity: { type: "task", id: t.id }, dedupeKey: "run:1" })).toHaveLength(0);
    const m = sent.filter((x) => x.chatId === String(OWNER)).at(-1)!;
    expect(m.html).toContain("упал");
    const manual = buttons(m).find((b) => b.text === "Сделать вручную")!;
    expect(manual.callback_data).toBe(`n:${ids[0]}:manual`);
    await press(OWNER, manual.callback_data!);
    expect(lastAnswer()).toBe("Берёте на себя");
    const [n] = await D().select().from(S().notifications).where(eq(S().notifications.id, ids[0]));
    expect(n.resolvedAt).not.toBeNull();
    expect((await audit("notification", ids[0])).length).toBe(1);
    expect(lastSent(String(OWNER))!.html).toContain("Сделайте вручную");
    await press(OWNER, manual.callback_data!);
    expect(lastAnswer()).toBe("Уже взято");
  });

  it("somebody else's alert cannot be taken over", async () => {
    const ids = await pult.alertFailure({ title: "Сбой", dedupeKey: "run:2", to: [owner.id] });
    await press(ANNA, `n:${ids[0]}:manual`);
    expect(lastAnswer()).toBeDefined();
    const [n] = await D().select().from(S().notifications).where(eq(S().notifications.id, ids[0]));
    expect(n.resolvedAt).toBeNull();
  });
});

describe("the state of dialogs is short-lived", () => {
  it("an old pending state is ignored", async () => {
    const st = await import("@/lib/tgpult/state");
    await st.setPending("4444", { kind: "files", files: [], caption: "", groupId: null, awaitSearch: false, at: Date.now() - 31 * 60_000 });
    expect(await st.getPending("4444")).toBeNull();
    await st.clearPending("4444");
  });
});
