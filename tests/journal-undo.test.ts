/** П6: /journal в боте. [Отменить] только там, где окно отмены (undoUntil) ещё открыто; нажатие реально снимает отправку/предложение. */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));
const outbox: string[] = [];
vi.mock("@/lib/crm/service", async (orig) => {
  const real = await orig<typeof import("@/lib/crm/service")>();
  return {
    ...real,
    sendMessage: vi.fn(async (_c: string, text: string) => { outbox.push(text); return { message: { delivery: "sent" } }; }),
    ensureConversation: vi.fn(async () => ({ id: "conv-1", channel: "whatsapp" })),
    preferredConversation: vi.fn(async () => null),
  };
});

let dbm: typeof import("@/lib/db");
let tg: typeof import("@/lib/notify/telegram");
let link: typeof import("@/lib/notify/link");
let bot: typeof import("@/lib/bot");
let tgm: typeof import("@/lib/telegram");
let envm: typeof import("@/lib/env");
let act: typeof import("@/lib/engine/actions");
const D = () => dbm.db();
const S = () => dbm.schema;
const OWNER = 1001, IVAN = 3001;
type Msg = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string; url?: string }[][] };
const sent: Msg[] = [];
const answers: (string | undefined)[] = [];
const edits: { data: string }[][][] = [];
let mid = 700, upd = 0, contactId = "";
const fake = {
  send: async (chatId: string, html: string, keyboard?: Msg["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async (_id: string, text?: string) => { answers.push(text); },
  clearKeyboard: async () => undefined,
  editKeyboard: async (_c: string, _m: number, kb: never) => { edits.push(kb); },
};
const say = (chat: number, text: string) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: chat }, text } as never });
const press = (chat: number, data: string, kb?: Msg["keyboard"]) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: chat }, message: { chat: { id: chat, type: "private" }, message_id: mid, reply_markup: kb ? { inline_keyboard: kb } : undefined } } as never });
const undoBtns = (m?: Msg) => (m?.keyboard ?? []).flat().filter((b) => /^jr:[rp]:/.test(b.callback_data ?? ""));
const last = () => sent[sent.length - 1];

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  tg = await import("@/lib/notify/telegram"); link = await import("@/lib/notify/link"); bot = await import("@/lib/bot");
  tgm = await import("@/lib/telegram"); envm = await import("@/lib/env"); act = await import("@/lib/engine/actions");
  tg.setTelegramTransport(fake as never);
  tgm.setTelegramFetch((async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }))) as never);
  const [o] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  const [a] = await D().insert(S().users).values({ email: "i@t.l", name: "Иван", passwordHash: "x", role: "staff", job: "master", businesses: ["homestory"] } as never).returning();
  for (const [u, c] of [[o, OWNER], [a, IVAN]] as const) expect((await link.consumeLinkCode((await link.createLinkCode(u.id)).code, String(c))).status).toBe("ok");
});
afterAll(async () => { tg.setTelegramTransport(undefined); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.WHATSAPP_TOKEN = "t"; process.env.WHATSAPP_PHONE_ID_HOMESTORY = "1"; envm.resetEnvCache();
  sent.length = 0; answers.length = 0; edits.length = 0; outbox.length = 0;
  await D().execute(sql`truncate tasks, contacts, conversations, messages, automation_runs, ai_proposals, approvals restart identity cascade`);
  const [c] = await D().insert(S().contacts).values({ name: "Анна", phone: "+37120000000", language: "lv" } as never).returning();
  contactId = c.id;
});

async function openRun(ref = "rule:hs.stage:1") {
  const [t] = await D().insert(S().tasks).values({ title: "Сообщение о новом этапе", kind: "outbox", business: "homestory", contactId, draft: "Ваш заказ готов", channel: "whatsapp", refKey: ref } as never).returning();
  const now = new Date();
  const r = await act.sendDraftTask(t, "homestory", now);
  expect(r).toMatchObject({ scheduled: true });
  const [run] = await D().insert(S().automationRuns).values({
    ruleKey: "hs.stage", triggerKind: "event", idempotencyKey: `k:${ref}`, status: "succeeded", finishedAt: now, undoUntil: r.undoUntil!,
    steps: [{ action: "send", status: "done", output: { taskId: t.id }, at: now.toISOString() }],
  } as never).returning();
  return { t, run };
}
const proposal = (over: Record<string, unknown>) => D().insert(S().aiProposals).values({ agentKey: "content_plan_writer", fn: "content.slot", business: "homestory", status: "executing", dedupeKey: `d:${Math.random()}`, payload: { title: "Пост про кухню" }, undoUntil: new Date(Date.now() + 4 * 60_000), executedAt: new Date(), ...over } as never).returning().then((x) => x[0]);

describe("/journal", () => {
  it("кнопка «Отменить» только у строк с открытым окном; закрытое окно и сделанное — без кнопки", async () => {
    const { run } = await openRun();
    const open = await proposal({});
    await proposal({ payload: { title: "Старый пост" }, status: "done", undoUntil: new Date(Date.now() - 3600_000), executedAt: new Date(Date.now() - 7200_000) });
    await say(OWNER, "/journal");
    const m = last();
    expect(m.html).toMatch(/Что сделал ИИ/);
    const data = undoBtns(m).map((b) => b.callback_data);
    expect(data).toHaveLength(2);
    expect(data).toContain(`jr:r:${run.id}`);
    expect(data).toContain(`jr:p:${open.id}`);
    expect(m.html).toMatch(/можно отменить/);
    expect(m.html).toMatch(/Старый пост/);
    expect(m.html).not.toMatch(/Ошибк|error/i);
  });

  it("пустой журнал: честная пустая строка и ссылка в панель", async () => {
    await say(OWNER, "/journal");
    expect(undoBtns(last())).toHaveLength(0);
    expect(last().html).toMatch(/За последние 3/);
  });

  it("нажатие снимает автоотправку: задача без send_after, сообщение не уходит; второе нажатие — «поздно»", async () => {
    const { t, run } = await openRun();
    await say(OWNER, "/journal");
    const kb = last().keyboard;
    await press(OWNER, `jr:r:${run.id}`, kb);
    expect(answers.at(-1)).toMatch(/Отменил|отмен/i);
    const [after] = await D().select().from(S().tasks).where(eq(S().tasks.id, t.id));
    expect(after.sendAfter).toBeNull();
    expect((await act.deliverDueScheduled(new Date(Date.now() + 3_600_000))).sent).toBe(0);
    expect(outbox).toHaveLength(0);
    expect(edits.length).toBe(1);
    await press(OWNER, `jr:r:${run.id}`, kb);
    expect(answers.at(-1)).toMatch(/поздно|нельзя|уже/i);
  });

  it("предложение ИИ: отмена в окне → cancelled; после окна — «поздно», статус не меняется", async () => {
    const p = await proposal({});
    await press(OWNER, `jr:p:${p.id}`);
    expect((await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, p.id)))[0]).toMatchObject({ status: "cancelled", blockedReason: "Отменено в окне отмены" });
    const late = await proposal({ undoUntil: new Date(Date.now() - 60_000) });
    await press(OWNER, `jr:p:${late.id}`);
    expect(answers.at(-1)).toMatch(/поздно|нельзя|уже/i);
    expect((await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, late.id)))[0].status).toBe("executing");
  });

  it("сотрудник без доступа к журналу не видит и отменить не может", async () => {
    const p = await proposal({});
    await say(IVAN, "/journal");
    expect(undoBtns(last())).toHaveLength(0);
    await press(IVAN, `jr:p:${p.id}`);
    expect((await D().select().from(S().aiProposals).where(eq(S().aiProposals.id, p.id)))[0].status).toBe("executing");
  });

  it("предложение про клиента Polar: заголовок общий, текста клиента нет", async () => {
    await proposal({ business: "polar", fn: "message.send", payload: { title: "Ответ Анне Петровой про боль в спине" } });
    await say(OWNER, "/journal");
    expect(last().html).not.toMatch(/Анне|Петров|спине/);
    expect(last().html).toMatch(/Polar/);
  });
});
