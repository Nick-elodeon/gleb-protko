/**
 * S14 + ИИ: серые случаи отписки. Правила первые и решающие (ясное «да» / «нет» — без модели). Серое у HomeStory — модель через общий
 * контур ИИ (шлюз, бюджет, журнал): уверенно «да» (≥ 0,8) — остановка; уверенно «нет» — ничего; не уверена / ИИ выключен / сбой —
 * решение человеку «Остановить автосообщения?» [Да] [Нет]. Polar: модель не вызывается НИКОГДА, при любом тексте и флаге.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let client: typeof import("@/lib/ai/client");
let envm: typeof import("@/lib/env");
let flags: typeof import("@/lib/auth/flags");
let unsub: typeof import("@/lib/consent/unsubscribe");
const D = () => dbm.db();
const S = () => dbm.schema;
let ownerId = "", seq = 0;

beforeAll(async () => {
  dbm = await import("@/lib/db"); client = await import("@/lib/ai/client"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags");
  await import("@/lib/ai"); await import("@/lib/approvals");
  unsub = await import("@/lib/consent/unsubscribe");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate approvals, consent_records, settings, conversations, messages, deals, activities restart identity cascade`);
  flags.clearFeatureFlagCache(); client.setFixtureClient(null);
  const [u] = await D().insert(S().users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  ownerId = u.id;
});

/** Клиент + диалог + входящее сообщение (id сообщения нужен для ключа «один раз на сообщение»). */
async function client_(business: "polar" | "homestory", mark: ("polar" | "homestory")[] = [business]) {
  const [c] = await D().insert(S().contacts).values({ name: "Анна Петрова", phone: `+371 29 ${100000 + ++seq}`, language: "ru" as never, businesses: mark }).returning();
  const [v] = await D().insert(S().conversations).values({ business, channel: "whatsapp", externalId: `37119${seq}`, contactId: c.id }).returning();
  return { contactId: c.id, convId: v.id };
}
async function message(convId: string, text: string) {
  const [m] = await D().insert(S().messages).values({ conversationId: convId, direction: "in", text, delivery: "delivered" }).returning();
  return m.id;
}
/** Приём (синхронно: правила, постановка в очередь) + обработчик задания воркера, вызванный напрямую. */
async function apply(business: "polar" | "homestory", contactId: string, convId: string, text: string, messageId?: string) {
  const id = messageId ?? (await message(convId, text));
  const q = await import("@/lib/queue");
  const sent = vi.mocked(q.enqueue);
  sent.mockClear();
  const first = await unsub.applyUnsubscribeIntent({ contactId, business, channel: "whatsapp", text, messageId: id });
  if (first !== "queued") { expect(sent).not.toHaveBeenCalled(); return { id, first, out: first }; }
  expect(sent).toHaveBeenCalledTimes(1);
  const [, data, opts] = sent.mock.calls[0] as unknown as [string, import("@/lib/consent/unsubscribe").UnsubGrayJob, { singletonKey: string }];
  expect(opts.singletonKey).toBe(`unsub:${id}`);
  expect(JSON.stringify(data)).not.toContain(text); // текст клиента в задание не кладём
  return { id, first, out: await (await import("@/lib/messaging/unsubscribe-gray")).handleUnsubGray(data) };
}
const contactOf = async (id: string) => (await D().select().from(S().contacts).where(eq(S().contacts.id, id)))[0];
const asks = () => D().select().from(S().approvals).where(eq(S().approvals.kind, "consent.unsubscribe"));
const model = (reply: (params: Record<string, any>, n: number) => unknown) => { const f = fixture(reply); client.setFixtureClient(f.client); return f; };

describe("правила первые: ясное «да» и ясное «нет» — без модели", () => {
  it("HomeStory: «Не пишите мне больше» — остановка правилом, модель не вызвана", async () => {
    const f = model(() => ({ unsubscribe: false, confidence: 1, reason: "x" }));
    const { contactId, convId } = await client_("homestory");
    expect((await apply("homestory", contactId, convId, "Не пишите мне больше")).out).toBe("unsubscribed");
    expect((await contactOf(contactId)).unsubscribedVia).toBe("rule:ru");
    expect(f.calls).toHaveLength(0);
    expect(await asks()).toHaveLength(0);
  });
  it("HomeStory: обычный текст и «пишите в вотсап» — ничего, модель не вызвана", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    const { contactId, convId } = await client_("homestory");
    for (const t of ["Хочу заказать шторы", "Не пишите сюда, пишите в вотсап", "Отпишите цену", "Vēlos atteikties no pasūtījuma", "Don't send the courier tomorrow"]) {
      expect((await apply("homestory", contactId, convId, t)).out, t).toBe("none");
    }
    expect(f.calls).toHaveLength(0);
    expect((await contactOf(contactId)).unsubscribedAt).toBeNull();
    expect(await asks()).toHaveLength(0);
  });
});

describe("серое у HomeStory: модель", () => {
  it("уверенно «да» (0,9) — автосообщения остановлены, текст ушёл в модель как недоверенный, запуск в журнале", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 0.9, reason: "asks to stop messages" }));
    const { contactId, convId } = await client_("homestory");
    expect((await apply("homestory", contactId, convId, "Хватит уже")).out).toBe("unsubscribed");
    expect(f.calls).toHaveLength(1);
    expect(JSON.stringify(f.calls[0].params.messages)).toContain("Хватит уже");
    const c = await contactOf(contactId);
    expect(c.unsubscribedVia).toBe("ai:ru");
    const runs = await D().select().from(S().aiRuns).where(eq(S().aiRuns.agentKey, "unsubscribe_intent"));
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("succeeded");
    expect(await asks()).toHaveLength(0);
    const feed = await D().select().from(S().notifications).where(eq(S().notifications.kind, "client_unsubscribed"));
    expect(feed).toHaveLength(1);
  });
  it("уверенно «нет» (0,9) — ничего не меняется, решения нет", async () => {
    model(() => ({ unsubscribe: false, confidence: 0.9, reason: "declines one offer" }));
    const { contactId, convId } = await client_("homestory");
    expect((await apply("homestory", contactId, convId, "Paldies, nevajag")).out).toBe("none");
    expect((await contactOf(contactId)).unsubscribedAt).toBeNull();
    expect(await asks()).toHaveLength(0);
  });
  it("низкая уверенность (0,6) — ничего не меняется, решение человеку; «Да» останавливает автосообщения", async () => {
    model(() => ({ unsubscribe: true, confidence: 0.6, reason: "unclear" }));
    const { contactId, convId } = await client_("homestory");
    expect((await apply("homestory", contactId, convId, "Not interested")).out).toBe("asked");
    expect((await contactOf(contactId)).unsubscribedAt).toBeNull();
    const [a] = await asks();
    expect(a).toMatchObject({ status: "pending", business: "homestory", entityType: "contact", entityId: contactId, risk: "low" });
    expect(a.title).toBe("Похоже, клиент просит не писать — остановить автосообщения?");
    expect(a.aiRunId).not.toBeNull();
    // карточка дошла до владельца
    const req = await D().select().from(S().notifications).where(eq(S().notifications.kind, "approval_requested"));
    expect(req.map((n) => n.userId)).toContain(ownerId);
    const { decide } = await import("@/lib/approvals");
    const r = await decide({ userId: ownerId }, a.id, "approve");
    expect(r.settled).toBe("done");
    const c = await contactOf(contactId);
    expect(c.unsubscribedAt).not.toBeNull();
    expect(c.unsubscribedVia).toBe("decision");
    // согласия на маркетинг сняты той же остановкой
    const rec = await D().select().from(S().consentRecords).where(eq(S().consentRecords.contactId, contactId));
    expect(rec.every((x) => x.status === "withdrawn")).toBe(true);
  });
  it("«Нет» в решении — ничего не меняется", async () => {
    model(() => ({ unsubscribe: false, confidence: 0.3, reason: "unclear" }));
    const { contactId, convId } = await client_("homestory");
    await apply("homestory", contactId, convId, "Не надо мне ваших акций");
    const [a] = await asks();
    const { decide } = await import("@/lib/approvals");
    await decide({ userId: ownerId }, a.id, "reject");
    expect((await contactOf(contactId)).unsubscribedAt).toBeNull();
  });
  it("ошибка модели — без падения, решение человеку", async () => {
    model(() => { throw new Error("overloaded"); });
    const { contactId, convId } = await client_("homestory");
    expect((await apply("homestory", contactId, convId, "Хватит")).out).toBe("asked");
    expect(await asks()).toHaveLength(1);
    expect((await contactOf(contactId)).unsubscribedAt).toBeNull();
  });
  it("ответ модели не по схеме — как ошибка", async () => {
    model(() => ({ unsubscribe: "yes", confidence: 7 }));
    const { contactId, convId } = await client_("homestory");
    expect((await apply("homestory", contactId, convId, "Хватит")).out).toBe("asked");
  });
  it("ИИ на паузе / нет ключа / бюджет исчерпан — модель не вызвана, решение человеку", async () => {
    const cfg = await import("@/lib/ai/config");
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    await cfg.updateAiConfig({ paused: true }, { kind: "user", id: ownerId });
    const a1 = await client_("homestory");
    expect((await apply("homestory", a1.contactId, a1.convId, "Хватит")).out).toBe("asked");
    await cfg.updateAiConfig({ paused: false, monthlyCents: 0 }, { kind: "user", id: ownerId });
    const a2 = await client_("homestory");
    expect((await apply("homestory", a2.contactId, a2.convId, "Хватит")).out).toBe("asked");
    await cfg.updateAiConfig({ monthlyCents: 6000 }, { kind: "user", id: ownerId });
    process.env.ANTHROPIC_API_KEY = ""; envm.resetEnvCache();
    const a3 = await client_("homestory");
    expect((await apply("homestory", a3.contactId, a3.convId, "Хватит")).out).toBe("asked");
    expect(f.calls).toHaveLength(0);
    expect(await asks()).toHaveLength(3);
    expect(await D().select().from(S().tasks)).toHaveLength(0); // ручного шага «ИИ» нет: решение и есть ручной путь
  });
  it("дубль сообщения — одно решение и один вызов модели; новое серое сообщение того же клиента обновляет то же решение", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 0.5, reason: "unclear" }));
    const { contactId, convId } = await client_("homestory");
    const { id } = await apply("homestory", contactId, convId, "Хватит");
    await apply("homestory", contactId, convId, "Хватит", id);
    expect(f.calls).toHaveLength(1);
    expect(await asks()).toHaveLength(1);
    await apply("homestory", contactId, convId, "Ну хватит же");
    expect(await asks()).toHaveLength(1);
    const req = await D().select().from(S().notifications).where(eq(S().notifications.kind, "approval_requested"));
    expect(req).toHaveLength(1);
  });
  it("клиент уже отписан — серое не зовёт модель и не создаёт решение", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    const { contactId, convId } = await client_("homestory");
    await D().update(S().contacts).set({ unsubscribedAt: new Date(), unsubscribedVia: "staff" }).where(eq(S().contacts.id, contactId));
    expect((await apply("homestory", contactId, convId, "Хватит")).out).toBe("none");
    expect(f.calls).toHaveLength(0);
    expect(await asks()).toHaveLength(0);
  });
});

describe("очередь: приём не ждёт модель", () => {
  it("серое HomeStory при приёме — только постановка в очередь, модель не вызвана, решения ещё нет", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 0.5, reason: "x" }));
    const { contactId, convId } = await client_("homestory");
    const id = await message(convId, "Хватит");
    expect(await unsub.applyUnsubscribeIntent({ contactId, business: "homestory", channel: "whatsapp", text: "Хватит", messageId: id })).toBe("queued");
    expect(f.calls).toHaveLength(0);
    expect(await asks()).toHaveLength(0);
  });
  it("повтор задания: один вызов модели и одно решение, даже после сбоя модели", async () => {
    const f = model(() => { throw new Error("overloaded"); });
    const { contactId, convId } = await client_("homestory");
    const id = await message(convId, "Хватит");
    const job = { contactId, business: "homestory" as const, channel: "whatsapp", messageId: id };
    expect(await (await import("@/lib/messaging/unsubscribe-gray")).handleUnsubGray(job)).toBe("asked");
    expect(await (await import("@/lib/messaging/unsubscribe-gray")).handleUnsubGray(job)).toBe("asked");
    expect(f.calls).toHaveLength(1);
    expect(await asks()).toHaveLength(1);
  });
  it("очереди нет — разбор в фоне без ожидания, решение появляется", async () => {
    model(() => ({ unsubscribe: true, confidence: 0.5, reason: "x" }));
    const q = await import("@/lib/queue");
    vi.mocked(q.enqueue).mockRejectedValueOnce(new Error("no pg-boss"));
    const { contactId, convId } = await client_("homestory");
    const id = await message(convId, "Хватит");
    expect(await unsub.applyUnsubscribeIntent({ contactId, business: "homestory", channel: "whatsapp", text: "Хватит", messageId: id })).toBe("queued");
    await vi.waitFor(async () => expect(await asks()).toHaveLength(1), { timeout: 5000, interval: 50 });
  });
});

describe("Polar: модель не вызывается никогда, текст никуда не уходит", () => {
  const TEXTS = ["Хватит", "Спам", "Не надо мне ваших акций", "Not interested", "Pietiek", "Paldies, nevajag", "Не пишите мне больше", "Хочу прийти в субботу, болит спина",
    "Stop, wait, I meant Tuesday", "Nerakstiet man vairs tādas lietas", "I don't need these messages", "Ну и надоели же вы"];
  it("диалог Polar, любой текст, даже с флагом ai.polar_triage_text — ноль вызовов, ноль запусков, решений нет", async () => {
    await flags.setFeatureFlag("ai.polar_triage_text", true);
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    for (const t of TEXTS) {
      const { contactId, convId } = await client_("polar");
      await apply("polar", contactId, convId, t);
    }
    expect(f.calls).toHaveLength(0);
    expect(await D().select().from(S().aiRuns)).toHaveLength(0);
    expect(await asks()).toHaveLength(0);
  });
  it("Polar: правила работают как раньше — «да» останавливает, «возможно» — строка в ленте", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    const a = await client_("polar");
    expect((await apply("polar", a.contactId, a.convId, "Не пишите мне больше")).out).toBe("unsubscribed");
    const b = await client_("polar");
    expect((await apply("polar", b.contactId, b.convId, "Спам")).out).toBe("maybe");
    const c = await client_("polar");
    expect((await apply("polar", c.contactId, c.convId, "Хватит")).out).toBe("none");
    expect(f.calls).toHaveLength(0);
  });
  it("диалог HomeStory, но клиент Polar (отметка или сделка) — модель не вызвана, даже с флагом", async () => {
    await flags.setFeatureFlag("ai.polar_triage_text", true);
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    const a = await client_("homestory", ["homestory", "polar"]);
    await apply("homestory", a.contactId, a.convId, "Хватит");
    const b = await client_("homestory", []);
    await D().insert(S().deals).values({ contactId: b.contactId, business: "polar", title: "Абонемент", stage: "new" } as never);
    await apply("homestory", b.contactId, b.convId, "Not interested");
    expect(f.calls).toHaveLength(0);
    expect(await D().select().from(S().aiRuns)).toHaveLength(0);
  });
  it("прямой вызов askUnsubAi с Polar — null, модели нет", async () => {
    const f = model(() => ({ unsubscribe: true, confidence: 1, reason: "x" }));
    const { askUnsubAi } = await import("@/lib/messaging/unsubscribe-gray");
    const { contactId, convId } = await client_("polar");
    const id = await message(convId, "Хватит");
    expect(await askUnsubAi({ business: "polar", contactId, messageId: id, text: "Хватит" })).toBeNull();
    expect(f.calls).toHaveLength(0);
  });
});
