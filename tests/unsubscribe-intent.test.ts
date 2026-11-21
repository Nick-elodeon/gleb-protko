/**
 * W3 (S14): «не пишите мне» / «отпишите» / «stop» / «nerakstiet vairs» по смыслу (правила RU/LV/EN, без модели): автосообщения этому
 * клиенту прекращаются (флаг на контакте), владельцу и менеджеру бизнеса строка в ленте, ручные сообщения сотрудника не блокируются.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";
import { detectUnsubscribe } from "@/lib/consent/unsubscribe-intent";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set() {}, delete() {} }) }));

const V = (t: string) => detectUnsubscribe(t).verdict;

describe("распознавание по смыслу (правила)", () => {
  it("RU: просьбы не писать", () => {
    for (const t of ["Не пишите мне больше", "не пишите мне", "Пожалуйста, не пишите!", "Больше не пишите и не звоните", "Перестаньте мне писать", "Прекратите рассылку", "Отпишите меня от рассылки", "Отпишите", "Отпишите, пожалуйста",
      "Удалите меня из рассылки", "Уберите мой номер из вашей базы", "Не хочу получать ваши сообщения", "Мне не нужна ваша реклама", "Оставьте меня в покое", "Не присылайте мне больше ничего", "стоп", "СТОП"]) expect(V(t), t).toBe("yes");
    expect(detectUnsubscribe("Не пишите мне больше").lang).toBe("ru");
  });
  it("LV: lūgumi nerakstīt", () => {
    for (const t of ["Nerakstiet vairs", "Lūdzu, nerakstiet man vairs!", "Nerakstiet man", "Atrakstieties", "Nesūtiet man ziņas", "Negribu vairs saņemt reklāmu", "Pārtrauciet sūtīt ziņas", "Atstājiet mani mierā", "Lūdzu atrakstiet mani no jūsu saraksta", "Izdzēsiet mani no saraksta", "Neraksti man vairs"]) expect(V(t), t).toBe("yes");
    expect(detectUnsubscribe("Nerakstiet vairs").lang).toBe("lv");
  });
  it("EN: stop / don't contact", () => {
    for (const t of ["stop", "STOP", "Stop.", "please stop", "Stop messaging me", "stop texting me!", "Don't text me again", "Do not contact me", "Unsubscribe", "Please unsubscribe me", "Remove me from your list", "no more messages please", "Leave me alone", "I don't want to receive your messages", "opt out"]) expect(V(t), t).toBe("yes");
    expect(detectUnsubscribe("Stop messaging me").lang).toBe("en");
  });
  it("обычная переписка и смена канала или времени — не отписка", () => {
    for (const t of ["Здравствуйте, хочу записаться на пятницу", "Отпишите цену на химчистку дивана", "Отпишите мне, пожалуйста, адрес", "Не пишите мне в Instagram, пишите в WhatsApp", "Не пишите мне ночью, пожалуйста", "Не звоните, пишите на почту", "Почему вы мне не пишете?", "Спасибо, всё получила",
      "Nerakstiet man uz WhatsApp", "Atrakstiet man cenu", "Sveiki, vēlos pierakstīties", "Paldies, rakstīšu vēlāk",
      "Hello, can I book for Friday?", "Stop by tomorrow at 10", "Please don't call me, email me instead", "Don't text me after 10pm", "bus stop near the salon", ""]) expect(V(t), t).toBe("no");
  });
  it("неясное («спам», «надоело») — только «возможно»; длинное письмо с фразой — тоже только «возможно»", () => {
    for (const t of ["Это спам", "Мне надоело", "Nogurdinat", "This is spam"]) expect(V(t), t).toBe("maybe");
    expect(V(`${"Здравствуйте, у меня вопрос по заказу. ".repeat(14)} Не пишите мне больше`)).toBe("maybe");
  });
});

describe("в базе: флаг, лента, автосообщения и ручные сообщения", () => {
  let dbm: typeof import("@/lib/db"); let svc: typeof import("@/lib/crm/service"); let gate: typeof import("@/lib/consent/gate");
  let unsub: typeof import("@/lib/consent/unsubscribe"); let auto: typeof import("@/lib/crm/automations"); let night: typeof import("@/lib/messaging/night");
  let eng: typeof import("@/lib/engine/actions"); let tg: typeof import("@/lib/notify/telegram"); let consent: typeof import("@/lib/consent");
  const D = () => dbm.db(); const S = () => dbm.schema;
  let ownerId = "", mgrHs = "", mgrPolar = "";
  const delivered: { chatId: string; html: string }[] = [];
  let seq = 0;
  const ingest = (business: "polar" | "homestory", text: string, phone: string) => svc.ingestInbound({ business, channel: "whatsapp", threadId: phone, contact: { name: "Анна Клиентова", phone }, text, externalMessageId: `m${++seq}` });
  const flagOf = async (id: string) => (await D().select().from(S().contacts).where(eq(S().contacts.id, id)))[0];
  const feedFor = async (uid: string) => (await D().select().from(S().notifications).where(eq(S().notifications.userId, uid))).filter((n) => n.kind === "client_unsubscribed");

  beforeAll(async () => {
    dbm = await import("@/lib/db"); await resetDb();
    svc = await import("@/lib/crm/service"); gate = await import("@/lib/consent/gate"); unsub = await import("@/lib/consent/unsubscribe");
    auto = await import("@/lib/crm/automations"); night = await import("@/lib/messaging/night"); eng = await import("@/lib/engine/actions");
    tg = await import("@/lib/notify/telegram"); consent = await import("@/lib/consent");
    tg.setTelegramTransport({ send: async (chatId: string, html: string) => { delivered.push({ chatId, html }); return { message_id: ++seq }; }, answer: async () => undefined, clearKeyboard: async () => undefined } as never);
    const mk = async (email: string, role: "owner" | "manager", businesses: ("polar" | "homestory")[], chat: string) =>
      (await D().insert(S().users).values({ email, name: email, passwordHash: "x", role, businesses, telegramChatId: chat } as never).returning())[0].id;
    ownerId = await mk("o@t.l", "owner", ["polar", "homestory"], "11");
    mgrHs = await mk("h@t.l", "manager", ["homestory"], "22");
    mgrPolar = await mk("p@t.l", "manager", ["polar"], "33");
  });
  afterAll(() => { tg.setTelegramTransport(undefined); });
  beforeEach(async () => {
    delivered.length = 0;
    await D().execute(sql`truncate contacts, conversations, messages, notifications, consent_records, ai_runs, tasks, activities, automations restart identity cascade`);
  });

  it("Polar, LV: флаг на контакте, согласия сняты, строка владельцу и менеджеру Polar (не HomeStory), модель не вызвана, Telegram без имени", async () => {
    const r = await ingest("polar", "Lūdzu, nerakstiet man vairs", "+37120000001");
    const c = await flagOf(r.contact!.id);
    expect(c.unsubscribedAt).not.toBeNull();
    expect(c.unsubscribedVia).toBe("rule:lv");
    expect((await feedFor(ownerId))).toHaveLength(1);
    expect((await feedFor(mgrPolar))).toHaveLength(1);
    expect((await feedFor(mgrHs))).toHaveLength(0);
    const n = (await feedFor(ownerId))[0];
    expect(n).toMatchObject({ title: "Клиент попросил не писать", entityType: "contact", entityId: c.id });
    expect(n.body).toContain("Анна Клиентова");
    // S7: в Telegram у Polar нет имени клиента
    expect(delivered.some((d) => d.html.includes("Анна"))).toBe(false);
    // Polar: правила, без модели
    expect(await D().select().from(S().aiRuns)).toHaveLength(0);
  });

  it("HomeStory, RU: лента владельцу и менеджеру HomeStory; повтор того же клиента второй строки не делает", async () => {
    const r = await ingest("homestory", "Не пишите мне больше, пожалуйста", "+37120000002");
    expect(await feedFor(ownerId)).toHaveLength(1);
    expect(await feedFor(mgrHs)).toHaveLength(1);
    expect(await feedFor(mgrPolar)).toHaveLength(0);
    await ingest("homestory", "Я же просила — не пишите", "+37120000002");
    expect(await feedFor(ownerId)).toHaveLength(1);
    expect((await flagOf(r.contact!.id)).unsubscribedAt).not.toBeNull();
  });

  it("неясное у Polar: только строка «Возможно…», флага нет; обычное сообщение — ничего", async () => {
    const a = await ingest("polar", "Это спам", "+37120000003");
    expect((await flagOf(a.contact!.id)).unsubscribedAt).toBeNull();
    expect((await feedFor(ownerId))[0].title).toBe("Возможно, клиент просит не писать");
    const b = await ingest("homestory", "Здравствуйте, хочу замер", "+37120000004");
    expect((await flagOf(b.contact!.id)).unsubscribedAt).toBeNull();
    expect(await feedFor(ownerId)).toHaveLength(1);
  });

  it("неясное у HomeStory без ИИ (сбой модели): флага нет, решение «Остановить автосообщения?» вместо строки «Возможно…»", async () => {
    const client = await import("@/lib/ai/client");
    client.setFixtureClient({ async create() { throw new Error("offline"); } } as never);
    try {
      await D().execute(sql`truncate approvals restart identity cascade`);
      const a = await ingest("homestory", "Это спам", "+37120000007");
      // приём только ставит задание в очередь; обработчик воркера вызываем напрямую
      const q = await import("@/lib/queue");
      const call = vi.mocked(q.enqueue).mock.calls.find((c) => (c[2] as { singletonKey?: string } | undefined)?.singletonKey === `unsub:${a.message!.id}`);
      expect(call).toBeTruthy();
      await (await import("@/lib/messaging/unsubscribe-gray")).handleUnsubGray(call![1] as never);
      expect((await flagOf(a.contact!.id)).unsubscribedAt).toBeNull();
      expect(await feedFor(ownerId)).toHaveLength(0);
      const ap = await D().select().from(S().approvals).where(eq(S().approvals.kind, "consent.unsubscribe"));
      expect(ap).toHaveLength(1);
      expect(ap[0]).toMatchObject({ entityId: a.contact!.id, status: "pending", business: "homestory" });
    } finally { client.setFixtureClient(null); }
  });

  it("автосообщения остановлены (правила, сервисные тоже, напоминания, ночной автоответ); ручное сообщение сотрудника уходит", async () => {
    const r = await ingest("homestory", "stop messaging me", "+37120000005");
    const id = r.contact!.id;
    // шлюз движка: и рассылка, и сервисное сообщение
    for (const marketing of [true, false]) {
      const g = await eng.gateMessage({ contactId: id, channel: "whatsapp", marketing });
      expect(g).toMatchObject({ ok: false, code: "unsubscribed" });
    }
    // шлюз без пометки «авто» (сотрудник сам, например счёт) не блокирует сервисное сообщение
    expect(await gate.checkSend({ contactId: id, channel: "whatsapp", marketing: false })).toEqual({ ok: true });
    // автоматизации и ночной автоответ
    const [a] = await D().insert(S().automations).values({ key: "t", name: "Напоминание", business: "homestory", channel: "whatsapp", trigger: "x", text: "Привет", enabled: true } as never).returning();
    const [contact] = await D().select().from(S().contacts).where(eq(S().contacts.id, id));
    expect(await auto.deliver(a, contact, "ref:1", {}, false)).toBe(false);
    expect((await D().select().from(S().tasks)).filter((t) => t.refKey === "ref:1")).toHaveLength(0);
    const conv = (await D().select().from(S().conversations))[0];
    const n = await night.nightAutoreply(conv.id, 4, new Date("2026-11-20T23:30:00Z"));
    expect(n).toMatchObject({ status: "skipped" });
    expect(n.reason).toMatch(/попросил не писать/);
    // сотрудник пишет сам: не блокируется (и не помечается как автосообщение)
    const sent = await svc.sendMessage(conv.id, "Хорошо, больше не пишем. Ваш заказ готов.", { authorId: ownerId, manual: true });
    expect(sent.message.delivery).toBe("manual_sent");
  });

  it("сотрудник снимает отметку: автосообщения снова возможны; согласия на рассылки сами не возвращаются", async () => {
    const r = await ingest("homestory", "unsubscribe", "+37120000006");
    const id = r.contact!.id;
    await unsub.setUnsubscribed(id, false, ownerId);
    expect((await flagOf(id)).unsubscribedAt).toBeNull();
    expect(await gate.checkSend({ contactId: id, channel: "whatsapp", marketing: false, auto: true })).toEqual({ ok: true });
    expect(await gate.checkSend({ contactId: id, channel: "whatsapp", marketing: true, auto: true })).toMatchObject({ ok: false });
    expect(await unsub.isUnsubscribed(id)).toBe(false);
    void consent;
  });
});
