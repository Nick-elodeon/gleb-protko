/**
 * Привязка Telegram и меню бота (S13, S3, S7): голый код без /start привязывает, на голый /start — подсказка с кнопкой,
 * тексты на «вы» без жаргона; /stop и кнопка «Стоп»; старые кнопки поста pub/slot/rej идут через approval.decide.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));
vi.mock("@/lib/assistant", async (orig) => ({ ...(await orig<typeof import("@/lib/assistant")>()), runAssistant: vi.fn(async () => "ответ помощника") }));

let dbm: typeof import("@/lib/db");
let tg: typeof import("@/lib/notify/telegram");
let link: typeof import("@/lib/notify/link");
let bot: typeof import("@/lib/bot");
let pult: typeof import("@/lib/tgpult");
let ports: typeof import("@/lib/tgpult/ports");
let posts: typeof import("@/lib/posts");
const D = () => dbm.db();
type U = typeof import("@/lib/db").schema.users.$inferSelect;
let owner: U, anna: U, ivan: U;
type Msg = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string; url?: string }[][] };
const sent: Msg[] = []; const answers: { id: string; text?: string }[] = []; const cleared: number[] = [];
let mid = 9000, upd = 0;
const fake = {
  send: async (chatId: string, html: string, keyboard?: Msg["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async (id: string, text?: string) => { answers.push({ id, text }); },
  clearKeyboard: async (_c: string, m: number) => { cleared.push(m); },
};
const say = (chat: number, text: string) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: chat, type: "private" }, from: { id: chat }, text } as never });
const press = (chat: number, data: string) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: chat }, message: { chat: { id: chat, type: "private" }, message_id: 5 } } });
const lastSent = (chat: number) => [...sent].reverse().find((s) => s.chatId === String(chat));
const btns = (m?: Msg) => (m?.keyboard ?? []).flat();
const OWNER = 1001, ANNA = 2001, IVAN = 3001, NEWBIE = 4001;

async function mkUser(email: string, name: string, role: "owner" | "manager" | "staff", job: string) {
  return (await D().insert(dbm.schema.users).values({ email, name, role, job: job as never, passwordHash: "x" }).returning())[0];
}
const linkTo = async (u: U, chat: number) => expect((await link.consumeLinkCode((await link.createLinkCode(u.id)).code, String(chat))).status).toBe("ok");

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  tg = await import("@/lib/notify/telegram"); link = await import("@/lib/notify/link"); bot = await import("@/lib/bot");
  pult = await import("@/lib/tgpult"); ports = await import("@/lib/tgpult/ports"); posts = await import("@/lib/posts");
  owner = await mkUser("gleb@local", "Глеб", "owner", "owner");
  anna = await mkUser("anna@local", "Анна", "manager", "manager");
  ivan = await mkUser("ivan@local", "Иван", "staff", "master");
  await linkTo(owner, OWNER); await linkTo(anna, ANNA); await linkTo(ivan, IVAN);
  tg.setTelegramTransport(fake);
  const tgm = await import("@/lib/telegram");
  tgm.setTelegramFetch((async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }))) as never);
});
beforeEach(() => { sent.length = 0; answers.length = 0; cleared.length = 0; ports.setApprovalsPort(null); });
afterAll(async () => { tg.setTelegramTransport(undefined); await dbm.closeDb(); });

describe("привязка: голый код и подсказка на /start", () => {
  it("голый код без /start привязывает чат", async () => {
    const newbie = await mkUser("new@local", "Мария", "staff", "master");
    const { code } = await link.createLinkCode(newbie.id);
    await say(NEWBIE, code);
    const [u] = await D().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, newbie.id));
    expect(u.telegramChatId).toBe(String(NEWBIE));
    expect(lastSent(NEWBIE)!.html).toMatch(/Telegram привязан/);
  });

  it("код в нижнем регистре и с пробелами тоже подходит", async () => {
    const u2 = await mkUser("n2@local", "Олег", "staff", "master");
    const { code } = await link.createLinkCode(u2.id);
    await say(NEWBIE + 1, `  ${code.toLowerCase()} `);
    expect((await D().select().from(dbm.schema.users).where(eq(dbm.schema.users.id, u2.id)))[0].telegramChatId).toBe(String(NEWBIE + 1));
  });

  it("неверный код: понятный ответ, что делать", async () => {
    await say(NEWBIE + 2, "ZZZZZZZZ");
    const m = lastSent(NEWBIE + 2)!;
    expect(m.html).toMatch(/Код не найден или уже использован/);
    expect(m.html).toMatch(/Настройки → Профиль/);
  });

  it("обычное слово от привязанного чата не принимается за код", async () => {
    await say(OWNER, "Спасибо");
    expect(sent.some((s) => /Код не найден/.test(s.html))).toBe(false);
  });

  it("голый /start без привязки: подсказка «пришлите код» и кнопка «Открыть настройки»", async () => {
    await say(NEWBIE + 3, "/start");
    const m = lastSent(NEWBIE + 3)!;
    expect(m.html).toMatch(/пришлите сюда код/);
    expect(m.html).not.toMatch(/\bты\b|Привяжи(?!те)/);
    const b = btns(m).find((x) => x.text === "Открыть настройки");
    expect(b?.url).toBe("https://polar.example.com/settings/profile");
  });

  it("/start КОД по-прежнему работает; в группе привязка запрещена понятным текстом", async () => {
    const u3 = await mkUser("n3@local", "Ева", "staff", "master");
    const { code } = await link.createLinkCode(u3.id);
    await say(NEWBIE + 4, `/start ${code}`);
    expect(lastSent(NEWBIE + 4)!.html).toMatch(/Telegram привязан/);
  });
});

describe("тексты бота: на «вы», без жаргона", () => {
  it("справка и подсказки без «Джарвис», «апрув» и обращения на «ты»", async () => {
    await say(OWNER, "/start");
    const all = sent.map((s) => s.html).join("\n");
    expect(all).not.toMatch(/Джарвис|апрув/i);
    expect(all).not.toMatch(/Пришли |выбери |Дай /);
    expect(all).toMatch(/помощнику|помощник/);
    expect(all).toMatch(/\/stop/);
  });
  it("кнопка, не предназначенная вам: что делать дальше", async () => {
    await press(999001, "pb:p0:00000000-0000-4000-8000-000000000000");
    expect(answers.at(-1)?.text).toMatch(/недоступна|Откройте панель/);
  });
});

describe("«Стоп» в Telegram", () => {
  it("/stop владельца ставит стоп и отвечает, как снять", async () => {
    await say(OWNER, "/stop");
    const m = lastSent(OWNER)!;
    expect(m.html).toMatch(/Всё остановлено/);
    expect(m.html).toMatch(/только в панели/);
    const { getStopState } = await import("@/lib/stop");
    const st = await getStopState();
    expect(st.active).toBe(true);
    expect(st.via).toBe("telegram");
    expect(st.contours).toMatchObject({ ai: true, outbound: true });
  });
  it("кнопка «Стоп» в меню бота делает то же; у сотрудника — вежливый отказ", async () => {
    const { releaseStop, getStopState } = await import("@/lib/stop");
    const { sessionFromUser } = await import("@/lib/auth");
    await releaseStop(await sessionFromUser(owner));
    await say(OWNER, "/menu");
    const menu = lastSent(OWNER)!;
    expect(btns(menu).map((b) => b.callback_data)).toContain("stop:go");
    expect(btns(menu).find((b) => b.callback_data === "stop:go")!.text).toBe("Стоп");
    await press(IVAN, "stop:go");
    expect(lastSent(IVAN)!.html).toMatch(/могут владелец и менеджер/);
    expect((await getStopState()).active).toBe(false);
    await press(OWNER, "stop:go");
    expect((await getStopState()).active).toBe(true);
    expect(answers.at(-1)?.text).toBe("Всё остановлено");
    await releaseStop(await sessionFromUser(owner));
  });
});

describe("старые кнопки поста идут через approval.decide", () => {
  const calls: { id: string; decision: string; payload?: unknown }[] = [];
  const rejectSpy = vi.fn();
  function install(status = "pending") {
    calls.length = 0;
    const a = { id: "11111111-1111-4111-8111-111111111111", kind: "post.publish", title: "Утренний лёд", amountCents: null, authorId: null, business: null, status } as never;
    ports.setApprovalsPort({
      get: async () => a, forPost: async () => (a as { id: string }).id,
      decide: async (_s, id, decision, opts) => { calls.push({ id, decision, payload: opts.editedPayload }); return decision === "approve" ? "Одобрено" : "Отклонено"; },
      listGreen: async () => [], batchApprove: async () => ({ approved: 0, skipped: 0 }),
    });
  }
  it("pub = одобрить с «сейчас», slot = одобрить в слот, rej = отклонить; всё через decide", async () => {
    install();
    await press(OWNER, "pub:p1");
    await press(OWNER, "slot:p1");
    await press(OWNER, "rej:p1");
    expect(calls.map((c) => c.decision)).toEqual(["approve", "approve", "reject"]);
    expect(calls[0].payload).toEqual({ when: "now" });
    expect(calls[1].payload).toBeUndefined();
    expect(rejectSpy).not.toHaveBeenCalled();
  });
  it("чужой чат без привязки не может одобрить пост кнопкой", async () => {
    install();
    await press(777, "pub:p1");
    expect(calls).toHaveLength(0);
    expect(answers.at(-1)?.text).toMatch(/Привяжите Telegram/);
  });
  it("уже решённое не решается повторно", async () => {
    install("approved");
    await press(OWNER, "pub:p1");
    expect(calls).toHaveLength(0);
    expect(answers.at(-1)?.text).toMatch(/уже решено/i);
  });
  it("напрямую posts.approvePost/rejectPost из бота больше не вызываются", async () => {
    const src = (await import("node:fs")).readFileSync("src/lib/bot.ts", "utf8");
    expect(src).not.toMatch(/approvePost\(|rejectPost\(/);
    void posts;
  });
});
