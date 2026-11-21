/**
 * W3 (Telegram): PIN для денег в чате (S13, D11). Задание PIN (хэш, слабый отказ), «Да» на деньгах просит PIN, ввод удаляется из чата,
 * раз в 7 дней, 5 ошибок = блок на 15 минут и уведомление в панели, без PIN деньги ведут в панель, поддельные нажатия ничего не решают.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));
vi.mock("@/lib/assistant", async (orig) => ({ ...(await orig<typeof import("@/lib/assistant")>()), runAssistant: vi.fn(async () => "ответ") }));

let dbm: typeof import("@/lib/db");
let tg: typeof import("@/lib/notify/telegram");
let link: typeof import("@/lib/notify/link");
let bot: typeof import("@/lib/bot");
let pult: typeof import("@/lib/tgpult");
let ports: typeof import("@/lib/tgpult/ports");
let pin: typeof import("@/lib/tgpult/pin");
let tgm: typeof import("@/lib/telegram");
const D = () => dbm.db();
const S = () => dbm.schema;
type U = typeof import("@/lib/db").schema.users.$inferSelect;
type A = import("@/lib/tgpult/ports").ApprovalView;
let owner: U;
type Msg = { chatId: string; html: string; keyboard?: { text: string; callback_data?: string; url?: string }[][] };
const sent: Msg[] = []; const answers: (string | undefined)[] = []; const deleted: number[] = []; const cleared: number[] = [];
let mid = 5000, upd = 0, deleteWorks = true;
const fake = {
  send: async (chatId: string, html: string, keyboard?: Msg["keyboard"]) => { sent.push({ chatId, html, keyboard }); return { message_id: ++mid }; },
  answer: async (_id: string, text?: string) => { answers.push(text); },
  clearKeyboard: async (_c: string, m: number) => { cleared.push(m); },
  deleteMessage: async (_c: string, m: number) => { if (deleteWorks) deleted.push(m); return deleteWorks; },
};
const OWNER = 1001;
const msg = (m: Record<string, unknown>) => bot.handleUpdate({ update_id: ++upd, message: { message_id: ++upd, chat: { id: OWNER, type: "private" }, from: { id: OWNER }, ...m } as never });
const say = (text: string) => msg({ text });
const press = (data: string) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: OWNER }, message: { chat: { id: OWNER, type: "private" }, message_id: 777 } } });
const last = () => sent[sent.length - 1];
const lastAnswer = () => answers[answers.length - 1];
const items = new Map<string, A>();
const decided: { id: string; decision: string; via?: string }[] = [];
const mk = (id: string, over: Partial<A> = {}) => { const a = { id, kind: "quote.send", title: `КП ${id}`, amountCents: 12000, authorId: null, business: "homestory", status: "pending", ...over } as A; items.set(id, a); return a; };
const me = async () => (await D().select().from(S().users).where(eq(S().users.id, owner.id)))[0];

beforeAll(async () => {
  dbm = await import("@/lib/db"); await resetDb();
  tg = await import("@/lib/notify/telegram"); link = await import("@/lib/notify/link"); bot = await import("@/lib/bot");
  pult = await import("@/lib/tgpult"); ports = await import("@/lib/tgpult/ports"); pin = await import("@/lib/tgpult/pin");
  tg.setTelegramTransport(fake as never);
  // a text that is not a PIN goes on to the assistant through the raw client: no network in tests
  tgm = await import("@/lib/telegram");
  tgm.setTelegramFetch((async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }))) as never);
  [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
  expect((await link.consumeLinkCode((await link.createLinkCode(owner.id)).code, String(OWNER))).status).toBe("ok");
});
afterAll(() => { tg.setTelegramTransport(undefined); ports.setApprovalsPort(null); });
beforeEach(async () => {
  sent.length = 0; answers.length = 0; deleted.length = 0; cleared.length = 0; items.clear(); decided.length = 0; deleteWorks = true;
  await D().execute(sql`delete from settings where key like 'tg.%'`);
  await D().execute(sql`truncate notifications restart identity cascade`);
  await pin.clearUserPin(owner.id);
  ports.setApprovalsPort({
    get: async (id) => items.get(id) ?? null,
    decide: async (_s, id, decision, o) => { decided.push({ id, decision, via: o.via }); items.get(id)!.status = decision === "approve" ? "approved" : "rejected"; return decision === "approve" ? "Одобрено" : "Отклонено"; },
    listGreen: async () => [], batchApprove: async () => ({ approved: 0, skipped: 0 }),
  });
});

describe("PIN: задание и хранение", () => {
  it("хранится хэшем, а не числом; слабые и неверные по формату PIN не принимаются", async () => {
    await pin.setUserPin(owner.id, "4821");
    const u = await me();
    expect(u.tgPinHash).toMatch(/^[0-9a-f]{32}:[0-9a-f]{64}$/);
    expect(u.tgPinHash).not.toContain("4821");
    expect(await pin.checkPinHash("4821", u.tgPinHash)).toBe(true);
    expect(await pin.checkPinHash("4822", u.tgPinHash)).toBe(false);
    expect(u.tgPinVerifiedAt).toBeNull();
    expect(pin.pinFormatError("12")).toBe("format");
    expect(pin.pinFormatError("12ab")).toBe("format");
    expect(pin.pinFormatError("1111")).toBe("weak");
    expect(pin.pinFormatError("1234")).toBe("weak");
    expect(pin.pinFormatError("987654")).toBe("weak");
    expect(pin.pinFormatError("4821")).toBeNull();
    await expect(pin.setUserPin(owner.id, "0000")).rejects.toThrow("weak");
  });

  it("без PIN: карточка с деньгами ведёт в панель, «Да» ничего не решает и честно говорит почему", async () => {
    mk("m1");
    await pult.deliverApproval("m1", [owner.id]);
    expect(last().keyboard!.flat().map((b) => b.text)).toEqual(["Открыть в панели"]);
    expect(last().html).toContain("Деньги подтверждаются PIN-ом");
    await press("appr:m1:ok");
    expect(decided).toHaveLength(0);
    expect(lastAnswer()).toMatch(/задайте PIN/);
    expect(last().html).toMatch(/подтвердите в панели/);
  });
});

describe("PIN в чате", () => {
  beforeEach(async () => { await pin.setUserPin(owner.id, "4821"); });

  it("«Да» на деньгах просит PIN; верный PIN удаляется из чата и выполняет решение", async () => {
    mk("m1");
    await pult.deliverApproval("m1", [owner.id]);
    expect(last().keyboard!.flat().map((b) => b.text.split(" ")[0])).toEqual(["Да", "Нет", "Комментарий", "Открыть"]);
    await press("appr:m1:ok");
    expect(decided).toHaveLength(0);
    expect(last().html).toMatch(/Введите PIN.*120 €/);
    await say("4821");
    expect(deleted).toHaveLength(1);
    expect(decided).toEqual([{ id: "m1", decision: "approve", via: "telegram" }]);
    expect(sent.some((s) => s.html.includes("PIN принят"))).toBe(true);
    expect(sent.some((s) => s.html.includes("4821"))).toBe(false);
    expect((await me()).tgPinVerifiedAt).not.toBeNull();
    // второй раз тем же PIN ничего не решает: ожидания больше нет
    await say("4821");
    expect(decided).toHaveLength(1);
  });

  it("неверный PIN: сообщение тоже удаляется, остаётся 4 попытки, решение не выполнено", async () => {
    mk("m1");
    await press("appr:m1:ok");
    await say("9999");
    expect(deleted).toHaveLength(1);
    expect(last().html).toBe("Неверный PIN. Осталось попыток: 4.");
    expect(decided).toHaveLength(0);
    expect((await me()).tgPinFails).toBe(1);
  });

  it("если Telegram не дал удалить сообщение, бот просит удалить его самим", async () => {
    mk("m1");
    await press("appr:m1:ok");
    deleteWorks = false;
    await say("4821");
    expect(sent.some((s) => /Не удалось удалить ваше сообщение с PIN/.test(s.html))).toBe(true);
    expect(decided).toHaveLength(1);
  });

  it("раз в 7 дней: после верного ввода «Да» спрашивает только сумму; через 8 дней снова PIN", async () => {
    mk("m1"); await press("appr:m1:ok"); await say("4821");
    mk("m2", { amountCents: 5000 });
    sent.length = 0;
    await press("appr:m2:ok");
    expect(last().html).toMatch(/Подтвердить: КП m2 на 50 €\?/);
    expect(last().keyboard!.flat().map((b) => b.callback_data)).toEqual(["appr:m2:okm", "appr:m2:mno"]);
    expect(decided).toHaveLength(1);
    await press("appr:m2:okm");
    expect(decided.map((d) => d.id)).toEqual(["m1", "m2"]);
    // 8 дней спустя
    await D().update(S().users).set({ tgPinVerifiedAt: new Date(Date.now() - 8 * 86_400_000) }).where(eq(S().users.id, owner.id));
    mk("m3", { amountCents: 5000 });
    await press("appr:m3:ok");
    expect(last().html).toMatch(/Введите PIN/);
    expect(decided).toHaveLength(2);
    // 6 дней спустя ещё действует
    await D().update(S().users).set({ tgPinVerifiedAt: new Date(Date.now() - 6 * 86_400_000) }).where(eq(S().users.id, owner.id));
    mk("m4", { amountCents: 5000 });
    await press("appr:m4:ok");
    expect(last().html).toMatch(/Подтвердить: КП m4/);
  });

  it("«Отмена» на экране суммы ничего не решает; поддельное okm без PIN ничего не решает", async () => {
    await pin.setUserPin(owner.id, "4821");
    mk("m1");
    await press("appr:m1:okm");
    expect(decided).toHaveLength(0);
    expect(last().html).toMatch(/Введите PIN/);
    await D().update(S().users).set({ tgPinVerifiedAt: new Date() }).where(eq(S().users.id, owner.id));
    await press("appr:m1:mno");
    expect(decided).toHaveLength(0);
    expect(lastAnswer()).toBe("Не подтверждаем.");
  });

  it("«Нет» на деньгах не требует PIN", async () => {
    mk("m1");
    await press("appr:m1:no");
    expect(decided).toEqual([{ id: "m1", decision: "reject", via: "telegram" }]);
  });

  it("5 ошибок подряд: блок на 15 минут, уведомление в панели, верный PIN в блоке не работает; потом снова", async () => {
    mk("m1");
    await press("appr:m1:ok");
    for (let i = 0; i < 4; i++) await say("1357");
    expect(last().html).toBe("Неверный PIN. Осталось попыток: 1.");
    await say("1357");
    expect(last().html).toMatch(/5 ошибок подряд: ввод PIN закрыт на 15 мин/);
    const u = await me();
    expect(u.tgPinLockedUntil!.getTime()).toBeGreaterThan(Date.now() + 14 * 60_000);
    expect(u.tgPinLockedUntil!.getTime()).toBeLessThan(Date.now() + 16 * 60_000);
    const n = await D().select().from(S().notifications).where(eq(S().notifications.kind, "security_alert"));
    expect(n.length).toBeGreaterThan(0);
    expect(n[0].userId).toBe(owner.id);
    expect(n[0].title).toMatch(/PIN в Telegram закрыт на 15 мин/);
    // в блоке «Да» ведёт в панель, верный PIN решение не выполняет
    await press("appr:m1:ok");
    expect(last().html).toMatch(/Ввод PIN закрыт до \d\d:\d\d/);
    expect(decided).toHaveLength(0);
    expect((await pin.verifyUserPin(owner.id, "4821")).ok).toBe(false);
    // блок кончился
    await D().update(S().users).set({ tgPinLockedUntil: new Date(Date.now() - 1000) }).where(eq(S().users.id, owner.id));
    await press("appr:m1:ok");
    await say("4821");
    expect(decided).toHaveLength(1);
  });

  it("W3-fx п.5: ошибки копятся, блок растёт 15 мин → 1 ч → 24 ч; после трёх блоков PIN снят и владелец получает «PIN сброшен из-за подбора»", async () => {
    const unlock = () => D().update(S().users).set({ tgPinLockedUntil: new Date(Date.now() - 1000) }).where(eq(S().users.id, owner.id));
    const wrong5 = async () => { let r: Awaited<ReturnType<typeof pin.verifyUserPin>> | null = null; for (let i = 0; i < 5; i++) r = await pin.verifyUserPin(owner.id, "1357"); return r!; };
    const minutesLeft = async () => Math.round(((await me()).tgPinLockedUntil!.getTime() - Date.now()) / 60_000);
    expect(await wrong5()).toMatchObject({ code: "locked", justLocked: true, minutes: 15, lockNo: 1 });
    expect(await minutesLeft()).toBe(15);
    await unlock();
    // ошибки не обнулились блоком: следующая ошибка — уже вторая серия
    expect(await pin.verifyUserPin(owner.id, "1357")).toMatchObject({ code: "wrong", left: 4 });
    for (let i = 0; i < 3; i++) await pin.verifyUserPin(owner.id, "1357");
    expect(await pin.verifyUserPin(owner.id, "1357")).toMatchObject({ code: "locked", minutes: 60, lockNo: 2 });
    expect(await minutesLeft()).toBe(60);
    await unlock();
    expect(await wrong5()).toMatchObject({ code: "locked", minutes: 24 * 60, lockNo: 3 });
    expect(await minutesLeft()).toBe(24 * 60);
    await unlock();
    // через бота: пятая ошибка четвёртой серии снимает PIN
    mk("m1");
    await press("appr:m1:ok");
    for (let i = 0; i < 5; i++) await say("1357");
    expect(last().html).toMatch(/PIN снят, владелец получил уведомление/);
    const u = await me();
    expect(u.tgPinHash).toBeNull();
    expect(u.tgPinFails).toBe(0);
    const n = await D().select().from(S().notifications).where(eq(S().notifications.kind, "security_alert"));
    expect(n.some((x) => x.userId === owner.id && x.title === "PIN сброшен из-за подбора")).toBe(true);
    expect(decided).toHaveLength(0);
    // без PIN деньги в чате ведут в панель
    await press("appr:m1:ok");
    expect(decided).toHaveLength(0);
  });

  it("верный PIN обнуляет накопленные ошибки: следующий блок снова 15 минут", async () => {
    for (let i = 0; i < 5; i++) await pin.verifyUserPin(owner.id, "1357");
    await D().update(S().users).set({ tgPinLockedUntil: new Date(Date.now() - 1000) }).where(eq(S().users.id, owner.id));
    expect((await pin.verifyUserPin(owner.id, "4821")).ok).toBe(true);
    let r: Awaited<ReturnType<typeof pin.verifyUserPin>> | null = null;
    for (let i = 0; i < 5; i++) r = await pin.verifyUserPin(owner.id, "1357");
    expect(r).toMatchObject({ code: "locked", minutes: 15, lockNo: 1 });
  });

  it("PIN голосом не принимается; ожидание гаснет через 5 минут", async () => {
    mk("m1");
    await press("appr:m1:ok");
    await msg({ voice: { file_id: "v", duration: 2 } });
    expect(last().html).toMatch(/PIN принимаю только текстом/);
    await D().execute(sql`update settings set value = jsonb_set(value, '{at}', to_jsonb(${Date.now() - 6 * 60_000}::bigint)) where key like 'tg.pin:%'`);
    deleted.length = 0;
    await say("4821");
    expect(deleted).toHaveLength(0);
    expect(decided).toHaveLength(0);
  });

  it("новая привязка Telegram сбрасывает «PIN уже вводили»", async () => {
    await D().update(S().users).set({ tgPinVerifiedAt: new Date() }).where(eq(S().users.id, owner.id));
    expect(pin.pinStateOf(await me()).state).toBe("fresh");
    expect((await link.consumeLinkCode((await link.createLinkCode(owner.id)).code, String(OWNER))).status).toBe("ok");
    expect(pin.pinStateOf(await me()).state).toBe("needed");
  });

  it("обычный текст из цифр без ожидания PIN не удаляется и не проверяется", async () => {
    await say("4821");
    expect(deleted).toHaveLength(0);
  });
});

describe("PIN и лимит из «Настройки → Профиль» (API)", () => {
  const call = async (body: unknown) => {
    const auth = await import("@/lib/auth");
    vi.spyOn(auth, "requireSession").mockResolvedValue({ userId: owner.id, role: "owner", name: "Глеб", job: "owner", businesses: ["polar", "homestory"], flags: {}, approveLimitCents: null, features: {} } as never);
    const route = await import("@/app/api/me/telegram-pin/route");
    return route.POST(new Request("https://polar.example.com/api/me/telegram-pin", { method: "POST", body: JSON.stringify(body) }));
  };
  beforeAll(async () => {
    const bcrypt = (await import("bcryptjs")).default;
    await D().update(S().users).set({ passwordHash: await bcrypt.hash("secret-pass", 4) }).where(eq(S().users.id, owner.id));
  });
  afterAll(() => { vi.restoreAllMocks(); });

  it("PIN задаётся только с верным паролем, слабый и короткий не принимаются, снимается тоже с паролем", async () => {
    expect((await call({ op: "set", pin: "4821", password: "wrong" })).status).toBe(403);
    expect((await me()).tgPinHash).toBeNull();
    expect((await call({ op: "set", pin: "12", password: "secret-pass" })).status).toBe(400);
    const weak = await call({ op: "set", pin: "1234", password: "secret-pass" });
    expect(weak.status).toBe(400);
    expect((await weak.json()).error).toMatch(/слишком простой/i);
    const ok = await call({ op: "set", pin: "4821", password: "secret-pass" });
    expect(ok.status).toBe(200);
    expect((await ok.json()).pinSet).toBe(true);
    expect((await me()).tgPinHash).toMatch(/^[0-9a-f]{32}:/);
    expect((await call({ op: "remove", password: "wrong" })).status).toBe(403);
    expect((await me()).tgPinHash).not.toBeNull();
    expect((await call({ op: "remove", password: "secret-pass" })).status).toBe(200);
    expect((await me()).tgPinHash).toBeNull();
  });

  it("лимит денег в чате меняет владелец; менеджер — нет", async () => {
    const r = await call({ op: "limit", euros: 500 });
    expect((await r.json()).limitCents).toBe(50000);
    expect(await pin.moneyLimitCents()).toBe(50000);
    const { clearSettingsCache } = await import("@/lib/settings");
    await call({ op: "limit", euros: 300 }); clearSettingsCache();
    expect(await pin.moneyLimitCents()).toBe(30000);
    const auth = await import("@/lib/auth");
    vi.spyOn(auth, "requireSession").mockResolvedValue({ userId: owner.id, role: "manager", name: "М", job: "manager", businesses: ["polar"], flags: {}, approveLimitCents: null, features: {} } as never);
    const route = await import("@/app/api/me/telegram-pin/route");
    const res = await route.POST(new Request("https://polar.example.com/api/me/telegram-pin", { method: "POST", body: JSON.stringify({ op: "limit", euros: 9999 }) }));
    expect(res.status).toBe(403);
  });
});
