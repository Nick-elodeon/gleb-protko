/**
 * W3 (Telegram, D11): деньги в чате только в пределах лимита (по умолчанию 300 €, настраивается) и с PIN; выше лимита, без суммы,
 * текст клиенту, высокий риск — только «Открыть в панели». Пост-кнопки и ответы-комментарии не обходят правило. Лимит и PIN из панели.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { chatRoute, DEFAULT_MONEY_LIMIT_CENTS, eur, isMoneyApproval } from "@/lib/tgpult/money";
import { renderApproval } from "@/lib/tgpult/render";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

type A = import("@/lib/tgpult/ports").ApprovalView;
const base = { telegramButtons: false, risk: null as null };

describe("chatRoute (чистые правила)", () => {
  it("лимит по умолчанию 300 €: до лимита включительно — деньги в чате, выше — панель", () => {
    expect(DEFAULT_MONEY_LIMIT_CENTS).toBe(30000);
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 30000 })).toEqual({ mode: "money", amountCents: 30000 });
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 30001 })).toEqual({ mode: "panel", reason: "over_limit" });
    expect(chatRoute({ ...base, kind: "discount", amountCents: 5000 }).mode).toBe("money");
    expect(chatRoute({ ...base, kind: "payment.refund", amountCents: 5000 }).mode).toBe("money");
  });
  it("лимит настраивается", () => {
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 50000 }, 100000).mode).toBe("money");
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 50000 }, 10000)).toEqual({ mode: "panel", reason: "over_limit" });
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 0 }, 0).mode).toBe("money");
  });
  it("деньги без суммы: панель (не угадываем)", () => {
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: null })).toEqual({ mode: "panel", reason: "no_amount" });
    expect(chatRoute({ ...base, kind: "ads.budget", amountCents: null })).toEqual({ mode: "panel", reason: "ads_spend" });
  });
  it("бюджет и возобновление рекламы — только панель при любой сумме (сервис не примет «Да» из Telegram); пауза — обычная карточка", () => {
    expect(chatRoute({ ...base, kind: "ads.budget", amountCents: 20000 })).toEqual({ mode: "panel", reason: "ads_spend" });
    expect(chatRoute({ ...base, kind: "ads.resume", amountCents: 20000 })).toEqual({ mode: "panel", reason: "ads_spend" });
    expect(chatRoute({ ...base, kind: "ads.budget", amountCents: 100 })).toEqual({ mode: "panel", reason: "ads_spend" });
    expect(chatRoute({ ...base, kind: "ads.pause", amountCents: null, telegramButtons: true }).mode).toBe("plain");
  });
  it("текст клиенту, высокий риск и ручной шаг — всегда панель, даже с малой суммой", () => {
    for (const k of ["campaign.send", "message.send", "outbox.send", "debt.reminder", "booking.message"]) expect(chatRoute({ ...base, kind: k, amountCents: 100 }), k).toEqual({ mode: "panel", reason: "client_text" });
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 100, risk: "high" })).toEqual({ mode: "panel", reason: "risk" });
    expect(chatRoute({ ...base, kind: "quote.send", amountCents: 100 }, undefined, { manual: true })).toEqual({ mode: "panel", reason: "manual" });
  });
  it("обычные решения без денег: кнопки; вид с запретом кнопок — панель", () => {
    expect(chatRoute({ ...base, kind: "post.publish", amountCents: null, telegramButtons: true }).mode).toBe("plain");
    expect(chatRoute({ ...base, kind: "rule.level_change", amountCents: null, telegramButtons: false })).toEqual({ mode: "panel", reason: "kind" });
    expect(isMoneyApproval({ kind: "post.publish", amountCents: 12000 })).toBe(true);
    expect(isMoneyApproval({ kind: "post.publish", amountCents: null })).toBe(false);
  });
  it("сумма пишется по-человечески", () => {
    expect(eur(12000)).toBe("120 €"); expect(eur(12050)).toBe("120,50 €"); expect(eur(30000)).toBe("300 €");
  });
});

describe("карточка Telegram по деньгам", () => {
  const a = (over: Partial<A> = {}): A => ({ id: "x1", kind: "quote.send", title: "КП №7", amountCents: 12000, authorId: null, business: "homestory", status: "pending", telegramButtons: false, ...over } as A);
  it("в лимите с PIN: Да / Нет / Комментарий; без PIN: только «Открыть в панели» и честный текст", () => {
    const withPin = renderApproval(a(), { money: { limitCents: 30000, pinSet: true } });
    expect(withPin.keyboard.flat().map((b) => b.text.split(" ")[0])).toEqual(["Да", "Нет", "Комментарий", "Открыть"]);
    expect(withPin.html).toContain("«Да» подтверждается PIN-ом");
    const noPin = renderApproval(a(), { money: { limitCents: 30000, pinSet: false } });
    expect(noPin.keyboard.flat().map((b) => b.text)).toEqual(["Открыть в панели"]);
    expect(noPin.html).toContain("Задайте его: Настройки → Профиль");
    // без контекста (старые вызовы): как раньше, деньги не решаются в чате
    expect(renderApproval(a()).keyboard.flat().map((b) => b.text)).toEqual(["Открыть в панели"]);
  });
  it("выше лимита: «Открыть в панели» и сумма с лимитом; LV-читатель получает латышский текст", () => {
    const over = renderApproval(a({ amountCents: 90000 }), { money: { limitCents: 30000, pinSet: true } });
    expect(over.keyboard.flat().map((b) => b.text)).toEqual(["Открыть в панели"]);
    expect(over.html).toContain("Сумма выше лимита 300 €: решение в панели.");
    const lv = renderApproval(a({ amountCents: 90000 }), { locale: "lv", money: { limitCents: 30000, pinSet: true } });
    expect(lv.keyboard.flat().map((b) => b.text)).toEqual(["Atvērt panelī"]);
    expect(lv.html).toContain("Summa pārsniedz limitu 300 €: lēmums panelī.");
  });
});

describe("в базе: лимит, комментарий, старые кнопки поста", () => {
  let dbm: typeof import("@/lib/db"); let tg: typeof import("@/lib/notify/telegram"); let link: typeof import("@/lib/notify/link");
  let bot: typeof import("@/lib/bot"); let ports: typeof import("@/lib/tgpult/ports"); let pin: typeof import("@/lib/tgpult/pin"); let pult: typeof import("@/lib/tgpult");
  let settings: typeof import("@/lib/settings"); let auth: typeof import("@/lib/auth");
  const D = () => dbm.db(); const S = () => dbm.schema;
  type U = typeof import("@/lib/db").schema.users.$inferSelect;
  let owner: U;
  const OWNER = 1001; let mid = 100, upd = 0;
  const sent: { html: string; keyboard?: { text: string; callback_data?: string }[][] }[] = []; const answers: (string | undefined)[] = [];
  const fake = { send: async (_c: string, html: string, keyboard?: never) => { sent.push({ html, keyboard }); return { message_id: ++mid }; }, answer: async (_i: string, t?: string) => { answers.push(t); }, clearKeyboard: async () => undefined, deleteMessage: async () => true };
  const press = (data: string) => bot.handleUpdate({ update_id: ++upd, callback_query: { id: `cb${upd}`, data, from: { id: OWNER }, message: { chat: { id: OWNER, type: "private" }, message_id: 5 } } });
  const items = new Map<string, A>(); const decided: string[] = [];
  const mk = (id: string, over: Partial<A> = {}) => { items.set(id, { id, kind: "quote.send", title: `КП ${id}`, amountCents: 20000, authorId: null, business: "homestory", status: "pending", telegramButtons: false, ...over } as A); };

  beforeAll(async () => {
    dbm = await import("@/lib/db"); await resetDb();
    tg = await import("@/lib/notify/telegram"); link = await import("@/lib/notify/link"); bot = await import("@/lib/bot");
    ports = await import("@/lib/tgpult/ports"); pin = await import("@/lib/tgpult/pin"); pult = await import("@/lib/tgpult");
    settings = await import("@/lib/settings"); auth = await import("@/lib/auth");
    tg.setTelegramTransport(fake as never);
    [owner] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "$2a$04$abcdefghijklmnopqrstuuJ4a9dMN9Ztdnd8pPP0lXqPEDXsdK9F6", role: "owner", businesses: ["polar", "homestory"] } as never).returning();
    expect((await link.consumeLinkCode((await link.createLinkCode(owner.id)).code, String(OWNER))).status).toBe("ok");
    await pin.setUserPin(owner.id, "4821");
    await D().update(S().users).set({ tgPinVerifiedAt: new Date() }).where(eq(S().users.id, owner.id));
  });
  afterAll(() => { tg.setTelegramTransport(undefined); ports.setApprovalsPort(null); vi.restoreAllMocks(); });
  beforeEach(async () => {
    sent.length = 0; answers.length = 0; items.clear(); decided.length = 0;
    await D().execute(sql`delete from settings where key = 'telegram.money_limit_cents'`); settings.clearSettingsCache();
    ports.setApprovalsPort({
      get: async (id) => items.get(id) ?? null,
      decide: async (_s, id, d) => { decided.push(`${id}:${d}`); items.get(id)!.status = d === "approve" ? "approved" : "rejected"; return d === "approve" ? "Одобрено" : "Отклонено"; },
      forPost: async () => "post1", listGreen: async () => [], batchApprove: async () => ({ approved: 0, skipped: 0 }),
    });
  });

  it("200 € при лимите 300 € — в чате; поменяли лимит на 100 € — та же карточка уходит в панель (без перезапуска)", async () => {
    mk("a1");
    await press("appr:a1:ok");
    expect(sent[sent.length - 1].html).toMatch(/Подтвердить: КП a1 на 200 €\?/);
    await settings.setSetting("telegram.money_limit_cents", 10000);
    await press("appr:a1:okm");
    expect(decided).toHaveLength(0);
    expect(answers[answers.length - 1]).toBe("Сумма 200 € выше лимита 100 €: подтвердите в панели.");
    await settings.setSetting("telegram.money_limit_cents", 30000);
    await press("appr:a1:okm");
    expect(decided).toEqual(["a1:approve"]);
  });

  it("страховка на сервере: «Да» на деньгах не проходит без свежего PIN, даже если вызвать решение напрямую", async () => {
    const approvals = await import("@/lib/tgpult/approvals");
    mk("a2");
    await D().update(S().users).set({ tgPinVerifiedAt: new Date(Date.now() - 9 * 86_400_000) }).where(eq(S().users.id, owner.id));
    await expect(approvals.assertMayApprove(owner.id, items.get("a2")!)).rejects.toThrow("pin");
    await D().update(S().users).set({ tgPinVerifiedAt: new Date() }).where(eq(S().users.id, owner.id));
    await expect(approvals.assertMayApprove(owner.id, items.get("a2")!)).resolves.toBeUndefined();
    mk("a3", { amountCents: 99999 });
    await expect(approvals.assertMayApprove(owner.id, items.get("a3")!)).rejects.toThrow("panel");
  });

  it("старые кнопки поста не обходят правило: пост с суммой решается как деньги, то есть не здесь", async () => {
    mk("post1", { kind: "post.publish", amountCents: 15000, title: "Пост" });
    await press("pub:post-1");
    expect(decided).toHaveLength(0);
    mk("post1", { kind: "post.publish", amountCents: null, title: "Пост", telegramButtons: true });
    await press("pub:post-1");
    expect(decided).toEqual(["post1:approve"]);
  });

  it("W3-fx п.7: старые кнопки поста отвечают на языке человека (lv), а не всегда по-русски", async () => {
    await D().update(S().users).set({ locale: "lv" }).where(eq(S().users.id, owner.id));
    try {
      mk("post1", { kind: "post.publish", amountCents: 15000, title: "Пост" });
      await press("pub:post-1");
      expect(answers[answers.length - 1]).toBe("Teksts klientam vai nauda: lēmums panelī.");
      expect(sent[sent.length - 1].html).toMatch(/Teksts klientam vai nauda/);
      mk("post1", { kind: "post.publish", amountCents: null, title: "Пост", telegramButtons: true, status: "approved" } as never);
      await press("pub:post-1");
      expect(answers[answers.length - 1]).toBe("Tas jau ir izlemts");
    } finally {
      await D().update(S().users).set({ locale: "ru" }).where(eq(S().users.id, owner.id));
    }
  });

  it("ответ-комментарий на карточку с деньгами закрывает её как «Нет», на карточку выше лимита ничего не решает", async () => {
    mk("c1"); mk("c2", { amountCents: 99999 });
    const cards = await import("@/lib/tgpult/cards");
    const { sessionFromUser } = await import("@/lib/auth");
    const sess = await sessionFromUser(owner);
    await cards.rememberCard(String(OWNER), 41, { approvalId: "c1", mode: "card" });
    await cards.rememberCard(String(OWNER), 42, { approvalId: "c2", mode: "card" });
    const canDecide = async () => true;
    await cards.handleCardReply(String(OWNER), owner, sess, 41, "дорого", canDecide);
    expect(decided).toEqual(["c1:reject"]);
    await cards.handleCardReply(String(OWNER), owner, sess, 42, "дорого", canDecide);
    expect(decided).toEqual(["c1:reject"]);
    void pult; void auth;
  });
});
