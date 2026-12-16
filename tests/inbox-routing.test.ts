/**
 * «Входящие» и распределение (16.12, переезд из Bitrix): заявка из первой переписки, «Принять / Изменить / Не заявка»,
 * разбор Polar (ИИ читает, здоровье — только пометка), «Не распределено», таймер первого ответа в рабочих минутах,
 * автоответ раз за ночь, «Передать другому» с уведомлением, услуги из миграции, смета из переписки.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetAiDb, fixture, promptText } from "./ai-setup";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
const sent: { channel: string; to: string; text: string }[] = [];
const ready = { on: false };
vi.mock("@/lib/crm/channels", async (orig) => ({
  ...(await orig<typeof import("@/lib/crm/channels")>()),
  channelReady: async () => ready.on,
  sendOut: async (conv: { channel: string; externalId: string }, _c: unknown, text: string) => { sent.push({ channel: conv.channel, to: conv.externalId, text }); return `out-${sent.length}`; },
}));

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/crm/service");
let leads: typeof import("@/lib/crm/leads");
let routing: typeof import("@/lib/crm/routing");
let client: typeof import("@/lib/ai/client");
let triage: typeof import("@/lib/messaging/triage");
let webhooks: typeof import("@/lib/crm/webhooks");
let unrouted: typeof import("@/lib/crm/unrouted");
let envm: typeof import("@/lib/env");
let flags: typeof import("@/lib/auth/flags");
const D = () => dbm.db();
const S = () => dbm.schema;
const riga = (s: string) => new Date(`${s}+02:00`);
// Среда 2026-12-23, 12:00 по Риге: обе компании открыты.
const OPEN = riga("2026-12-23T12:00:00");
let owner = "", anna = "", ilze = "", polarAdmin = "";
let seq = 0;

beforeAll(async () => {
  dbm = await import("@/lib/db"); svc = await import("@/lib/crm/service"); leads = await import("@/lib/crm/leads"); routing = await import("@/lib/crm/routing");
  client = await import("@/lib/ai/client"); triage = await import("@/lib/messaging/triage"); webhooks = await import("@/lib/crm/webhooks");
  unrouted = await import("@/lib/crm/unrouted"); envm = await import("@/lib/env"); flags = await import("@/lib/auth/flags");
  await import("@/lib/ai");
});
afterAll(async () => { client.setFixtureClient(null); await dbm.closeDb(); });
beforeEach(async () => {
  process.env.ANTHROPIC_API_KEY = "test"; envm.resetEnvCache();
  await resetAiDb();
  await D().execute(sql`truncate approvals, consent_records, settings, conversations, messages, deals, inbox_leads, unrouted_messages, webhook_events, notifications, estimates restart identity cascade`);
  await D().execute(sql`update inbox_routing set auto_reply_on = true, auto_lead = true, skip_off_shift = true, reminder_min = 15, escalation_min = 30`);
  routing.clearRoutingCache(); flags.clearFeatureFlagCache(); client.setFixtureClient(null);
  sent.length = 0; ready.on = false;
  const u = async (name: string, role: string, job: string, businesses: string[]) => (await D().insert(S().users).values({ email: `${name}@t.l`, name, passwordHash: "x", role: role as never, job: job as never, businesses: businesses as never }).returning())[0].id;
  owner = await u("Глеб", "owner", "owner", ["polar", "homestory"]);
  anna = await u("Анна Б.", "manager", "manager", ["homestory"]);
  ilze = await u("Илзе К.", "manager", "manager", ["homestory"]);
  polarAdmin = await u("Марта", "manager", "admin", ["polar"]);
});

const wa = (business: "homestory" | "polar", text: string, at = OPEN, extra: Partial<Parameters<typeof import("@/lib/crm/service").ingestInbound>[0]> = {}) =>
  svc.ingestInbound({ business, channel: "whatsapp", threadId: extra.threadId ?? `3712000${++seq}`, contact: { name: "Илзе Берзиня", phone: `+3712000${seq}` }, text, externalMessageId: `wa:${++seq}`, at, ...extra });
const leadsOf = async (contactId: string) => D().select().from(S().inboxLeads).where(eq(S().inboxLeads.contactId, contactId));
const dealsOf = async (contactId: string) => D().select().from(S().deals).where(eq(S().deals.contactId, contactId));

describe("услуги и воронки из миграции", () => {
  it("услуги HomeStory и Polar, «Не заявка» у обоих; «Заказ» — 6 рабочих этапов", async () => {
    const rows = await D().select().from(S().services);
    expect(rows.filter((r) => r.business === "homestory").map((r) => r.nameRu)).toEqual(expect.arrayContaining(["Заказ", "Химчистка", "Не заявка"]));
    expect(rows.filter((r) => r.business === "polar").map((r) => r.nameRu)).toEqual(expect.arrayContaining(["Запись", "Абонемент", "Аренда купели", "Не заявка"]));
    expect(rows.find((r) => r.key === "order")?.pipelineKey).toBe("hs_sewing");
    expect(rows.find((r) => r.key === "tub_rent")?.pipelineKey).toBe("polar_tubs");
    const { PIPELINES } = await import("@/lib/crm/constants");
    expect(PIPELINES.find((p) => p.key === "hs_sewing")!.stages.map((s) => s.label)).toEqual(["Новая", "Замер назначен", "Смета отправлена", "Предоплата", "Пошив / заказ у поставщика", "Монтаж"]);
    const pipes = await D().select().from(S().pipelines).where(eq(S().pipelines.business, "polar"));
    expect(pipes.map((p) => p.key)).toEqual(expect.arrayContaining(["polar_booking", "polar_pass", "polar_tubs"]));
  });
});

describe("заявка из первой переписки", () => {
  it("первое сообщение → сделка «Новая» в «Заказе», ждёт «Принять», предложение правилами: изделия и ответственный на смене", async () => {
    const r = await wa("homestory", "Римские в спальню и тюль в гостиную. Спальня: ширина 2,40, высота 1,60");
    if (r.duplicate) throw new Error("dup");
    const [deal] = await dealsOf(r.contact.id);
    expect(deal.stage).toBe("hs_sewing:lead");
    expect(deal.status).toBe("open");
    const [lead] = await leadsOf(r.contact.id);
    expect(lead).toMatchObject({ status: "pending", serviceKey: "order", conversationId: r.conversation.id, suggestedBy: "rules" });
    expect(lead.productKinds).toEqual(expect.arrayContaining(["roman", "curtains"]));
    expect([anna, ilze]).toContain(lead.suggestedOwnerId);
    expect(lead.ownerReason).toMatch(/на смене до 18:00/);
    // второе сообщение того же человека — та же заявка
    await wa("homestory", "И карниз тоже ваш", OPEN, { threadId: r.conversation.externalId });
    expect(await dealsOf(r.contact.id)).toHaveLength(1);
  });

  it("история (quiet) заявку не создаёт; поставщик и человек с открытой сделкой — тоже", async () => {
    const q = await wa("homestory", "старое письмо", OPEN, { quiet: true });
    if (q.duplicate) throw new Error("dup");
    expect(await dealsOf(q.contact.id)).toHaveLength(0);
    const [sup] = await D().insert(S().contacts).values({ name: "SIA Baltic Textile", phone: "+37129990001", businesses: ["homestory"], tags: ["supplier"] }).returning();
    await wa("homestory", "Прайс 2027", OPEN, { threadId: "37129990001", contact: { phone: "+37129990001" } });
    expect(await dealsOf(sup.id)).toHaveLength(0);
    const [c] = await D().insert(S().contacts).values({ name: "С открытой", phone: "+37129990002", businesses: ["homestory"] }).returning();
    await D().insert(S().deals).values({ business: "homestory", contactId: c.id, title: "Есть", stage: "hs_sewing:quote" });
    await wa("homestory", "Когда монтаж?", OPEN, { threadId: "37129990002", contact: { phone: "+37129990002" } });
    expect(await dealsOf(c.id)).toHaveLength(1);
    expect(await leadsOf(c.id)).toHaveLength(0);
  });

  it("никого нет на смене: ответственный всё равно предложен, с пометкой", async () => {
    const r = await wa("homestory", "Жалюзи на кухню", riga("2026-12-20T12:00:00")); // воскресенье
    if (r.duplicate) throw new Error("dup");
    const [lead] = await leadsOf(r.contact.id);
    expect(lead.suggestedOwnerId).toBeTruthy();
    expect(lead.ownerReason).toMatch(/никого нет на смене/);
  });
});

describe("«Принять» / «Изменить» / «Не заявка»", () => {
  it("«Принять»: ответственный на сделке, диалог передан ему, уведомление conversation_assigned", async () => {
    const r = await wa("homestory", "Римские шторы, 3 окна");
    if (r.duplicate) throw new Error("dup");
    const [lead] = await leadsOf(r.contact.id);
    const out = await leads.decideLead(lead.dealId, { action: "accept" }, { userId: owner, name: "Глеб" });
    expect(out.lead.status).toBe("accepted");
    expect(out.deal.ownerId).toBe(lead.suggestedOwnerId);
    const [conv] = await D().select().from(S().conversations).where(eq(S().conversations.id, r.conversation.id));
    expect(conv.assigneeId).toBe(lead.suggestedOwnerId);
    const notes = await D().select().from(S().notifications).where(and(eq(S().notifications.kind, "conversation_assigned"), eq(S().notifications.userId, lead.suggestedOwnerId!)));
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toMatch(/Илзе Берзиня/);
    expect((out.deal.custom as Record<string, { value: string[] }>).product_kinds.value).toEqual(["roman", "curtains"].filter((k) => lead.productKinds.includes(k)));
    // повтор «Принять» ничего не ломает
    await leads.decideLead(lead.dealId, { action: "accept" }, { userId: owner, name: "Глеб" });
    expect(await dealsOf(r.contact.id)).toHaveLength(1);
  });

  it("«Изменить»: другая услуга (Химчистка) — сделка на первом этапе её воронки, изделия сняты, другой ответственный", async () => {
    const r = await wa("homestory", "Римские шторы");
    if (r.duplicate) throw new Error("dup");
    const [lead] = await leadsOf(r.contact.id);
    const out = await leads.decideLead(lead.dealId, { action: "change", serviceKey: "cleaning", productKinds: ["roman"], ownerId: ilze }, { userId: anna, name: "Анна Б." });
    expect(out.deal.stage).toBe("hs_cleaning:request");
    expect(out.deal.ownerId).toBe(ilze);
    expect(out.deal.title).toMatch(/Химчистка$/);
    expect(out.lead).toMatchObject({ status: "accepted", serviceKey: "cleaning", productKinds: [] });
    await expect(leads.decideLead(lead.dealId, { action: "change", ownerId: polarAdmin }, { userId: anna, name: "Анна Б." })).rejects.toThrow(/не работает в этом бизнесе/);
  });

  it("«Не заявка»: сделка проиграна, диалог закрыт, следующие письма заявку не создают", async () => {
    const r = await wa("homestory", "Прайс на блэкаут-ткани 2027, просим подтвердить");
    if (r.duplicate) throw new Error("dup");
    const [lead] = await leadsOf(r.contact.id);
    expect(lead.notLeadReason).toBeTruthy();
    const out = await leads.decideLead(lead.dealId, { action: "not_lead", reason: "поставщик" }, { userId: anna, name: "Анна Б." });
    expect(out.deal.status).toBe("lost");
    expect(out.deal.lostReason).toBe("Не заявка: поставщик");
    const [conv] = await D().select().from(S().conversations).where(eq(S().conversations.id, r.conversation.id));
    expect(conv).toMatchObject({ status: "closed", slaDueAt: null });
    await wa("homestory", "Напоминаем о прайсе", OPEN, { threadId: r.conversation.externalId });
    expect(await dealsOf(r.contact.id)).toHaveLength(1);
  });
});

describe("Polar: ИИ читает переписку, здоровье — только пометка", () => {
  const out = { intent: "booking", language: "ru", urgency: "normal", summary: "Хочет записаться.", reply: "Здравствуйте! Подскажем свободное время.", next_action: "Предложить время.", service: "tub_rent", confidence: 0.9 };

  it("разбор Polar вызывает модель (решение владельца), предложение услуги от ИИ", async () => {
    const r = await wa("polar", "Сколько стоит аренда купели на выходные?");
    if (r.duplicate) throw new Error("dup");
    const f = fixture(() => out); client.setFixtureClient(f.client);
    const t = await triage.triageConversation(r.conversation.id, { kind: "user", id: owner });
    expect(t.mode).toBe("ai");
    expect(f.calls).toHaveLength(1);
    expect(promptText(f.calls[0])).toMatch(/аренда купели/);
    const [lead] = await leadsOf(r.contact.id);
    expect(lead).toMatchObject({ serviceKey: "tub_rent", suggestedBy: "ai", healthFlag: false, suggestedOwnerId: polarAdmin });
  });

  it("слова о здоровье: модель не вызвана, заявка с пометкой «проверить противопоказания» правилами", async () => {
    const r = await wa("polar", "У меня высокое давление, можно ли мне в купель?");
    if (r.duplicate) throw new Error("dup");
    const f = fixture(() => out); client.setFixtureClient(f.client);
    const t = await triage.triageConversation(r.conversation.id, { kind: "user", id: owner });
    expect(t.mode).toBe("manual");
    expect(f.calls).toHaveLength(0);
    const [lead] = await leadsOf(r.contact.id);
    expect(lead).toMatchObject({ healthFlag: true, suggestedBy: "rules" });
    expect(leads.HEALTH_FLAG_TEXT).toBe("упоминает здоровье — проверить противопоказания");
  });

  it("черновик Polar про здоровье не предлагается (нет решения «Ответ клиенту»)", async () => {
    const r = await wa("polar", "Можно записаться на субботу?");
    if (r.duplicate) throw new Error("dup");
    const f = fixture(() => ({ ...out, service: "booking", reply: "При беременности сауна противопоказана." })); client.setFixtureClient(f.client);
    await triage.triageConversation(r.conversation.id, { kind: "user", id: owner });
    expect(await D().select().from(S().approvals).where(eq(S().approvals.kind, "message.send"))).toHaveLength(0);
  });

  it("уведомления Polar без имени и текста клиента: new_message и conversation_assigned", async () => {
    const r = await wa("polar", "Болит спина, можно ли в сауну?");
    if (r.duplicate) throw new Error("dup");
    await wa("polar", "И ещё: давление высокое", OPEN, { threadId: r.conversation.externalId });
    const ld = await D().select().from(S().notifications).where(eq(S().notifications.kind, "lead"));
    expect(ld.length).toBeGreaterThan(0); // первое сообщение — новая заявка (пуш `lead`)
    for (const n of ld) { expect(n.title).toBe("Новая заявка · Polar"); expect(n.body).toBe(""); expect(n.entityType).toBe("conversation"); expect(n.entityId).toBe(r.conversation.id); }
    const nm = await D().select().from(S().notifications).where(eq(S().notifications.kind, "new_message"));
    expect(nm.length).toBeGreaterThan(0); // следующее — новое сообщение
    for (const n of nm) { expect(n.title).toBe("Новое сообщение · Polar"); expect(n.body).toBe(""); expect(n.entityId).toBe(r.conversation.id); }
    await leads.assignConversation(r.conversation.id, polarAdmin, { userId: owner, name: "Глеб" });
    const [as] = await D().select().from(S().notifications).where(eq(S().notifications.kind, "conversation_assigned"));
    expect(as.userId).toBe(polarAdmin);
    expect(`${as.title} ${as.body}`).not.toMatch(/Илзе|спина|сауну/);
    const ev = await D().select().from(S().domainEvents).where(eq(S().domainEvents.name, "inbox.new_message"));
    expect(ev.length).toBeGreaterThan(0);
  });
});

describe("«Передать другому»", () => {
  it("уведомление новому ответственному, себе — нет; человек другого бизнеса — отказ", async () => {
    const r = await wa("homestory", "Карнизы в зал");
    if (r.duplicate) throw new Error("dup");
    await leads.assignConversation(r.conversation.id, ilze, { userId: anna, name: "Анна Б." });
    const n = await D().select().from(S().notifications).where(eq(S().notifications.kind, "conversation_assigned"));
    expect(n.map((x) => x.userId)).toEqual([ilze]);
    expect(n[0].body).toMatch(/Анна Б\./);
    await leads.assignConversation(r.conversation.id, anna, { userId: anna, name: "Анна Б." });
    expect(await D().select().from(S().notifications).where(and(eq(S().notifications.kind, "conversation_assigned"), eq(S().notifications.userId, anna)))).toHaveLength(0);
    await expect(leads.assignConversation(r.conversation.id, polarAdmin, { userId: anna, name: "Анна Б." })).rejects.toThrow(/не работает/);
    const [lead] = await leadsOf(r.contact.id);
    const [deal] = await D().select().from(S().deals).where(eq(S().deals.id, lead.dealId));
    expect(deal.ownerId).toBe(anna);
  });
});

describe("«Не распределено»", () => {
  const waPayload = (phoneId: string, from: string, id: string, text: string) => ({
    object: "whatsapp_business_account",
    entry: [{ id: "waba", changes: [{ field: "messages", value: { metadata: { phone_number_id: phoneId }, contacts: [{ wa_id: from, profile: { name: "Новый" } }], messages: [{ from, id, timestamp: String(Math.floor(OPEN.getTime() / 1000)), type: "text", text: { body: text } }] } }] }],
  });

  it("сообщение на непривязанный номер не теряется: очередь + уведомление владельцу без текста; распределение создаёт диалог и заявку", async () => {
    await webhooks.handleMeta(waPayload("UNKNOWN-PHONE", "37126660001", "m1", "Хочу шторы в зал") as never);
    await webhooks.handleMeta(waPayload("UNKNOWN-PHONE", "37126660001", "m2", "И тюль") as never);
    await webhooks.handleMeta(waPayload("UNKNOWN-PHONE", "37126660001", "m1", "Хочу шторы в зал") as never); // повтор доставки
    expect(await D().select().from(S().conversations)).toHaveLength(0);
    const q = await unrouted.listUnrouted();
    expect(q).toHaveLength(2);
    const n = await D().select().from(S().notifications).where(eq(S().notifications.kind, "lead_unrouted"));
    expect(n.map((x) => x.userId)).toEqual([owner]);
    expect(n[0].body).not.toMatch(/шторы/);
    const r = await unrouted.routeUnrouted(q[0].id, "homestory", { userId: owner });
    expect(r.moved).toBe(2);
    expect(await unrouted.listUnrouted()).toHaveLength(0);
    const [conv] = await D().select().from(S().conversations);
    expect(conv.business).toBe("homestory");
    expect(await D().select().from(S().messages).where(eq(S().messages.conversationId, conv.id))).toHaveLength(2);
    expect(await D().select().from(S().inboxLeads).where(eq(S().inboxLeads.conversationId, conv.id))).toHaveLength(1);
  });

  it("номер из привязки (env) идёт в бизнес; resolveBusinessForAccount — одна функция", async () => {
    process.env.WHATSAPP_PHONE_ID_POLAR = "POLAR-PHONE"; envm.resetEnvCache();
    try {
      expect(await routing.resolveBusinessForAccount("whatsapp", "POLAR-PHONE")).toBe("polar");
      expect(await routing.resolveBusinessForAccount("whatsapp", "OTHER")).toBeNull();
      await webhooks.handleMeta(waPayload("POLAR-PHONE", "37126660002", "m3", "Запись на субботу") as never);
      const [conv] = await D().select().from(S().conversations);
      expect(conv.business).toBe("polar");
      expect(await unrouted.listUnrouted()).toHaveLength(0);
    } finally { delete process.env.WHATSAPP_PHONE_ID_POLAR; envm.resetEnvCache(); }
  });
});

describe("таймер первого ответа и автоответ", () => {
  // 16.12: с ИИ-ответом на первое сообщение («Черновик на одобрение», по умолчанию) шаблон новой заявке не уходит (tests/ai-replies.test.ts);
  // здесь — прежний шаблон, когда ИИ-ответ выключен
  beforeEach(async () => { await D().execute(sql`update inbox_routing set ai_reply_mode = 'off'`); routing.clearRoutingCache(); });
  it("ночное сообщение: «ждёт ответа» с 10:15 субботы (HomeStory, 15 мин рабочего времени)", async () => {
    const r = await wa("homestory", "Здравствуйте", riga("2026-12-25T21:00:00")); // пятница
    if (r.duplicate) throw new Error("dup");
    expect(r.conversation.slaDueAt?.toISOString()).toBe(riga("2026-12-26T10:15:00").toISOString());
    expect(await svc.slaDueFor("homestory", OPEN)).toEqual(new Date(OPEN.getTime() + 15 * 60_000));
  });

  it("автоответ один раз за ночь, на языке клиента; днём, в режиме истории и клиенту «не писать» — нет", async () => {
    ready.on = true;
    const thread = "37121110001";
    const night = async (s: string, quiet = false) => wa("homestory", "Добрый вечер", riga(s), { threadId: thread, contact: { name: "Рута", phone: `+${thread}`, language: "ru" }, quiet });
    await night("2026-12-25T23:00:00");
    await night("2026-12-26T03:00:00");
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toMatch(/ответим утром/);
    await night("2026-12-28T12:00:00"); // понедельник днём
    expect(sent).toHaveLength(1);
    await night("2026-12-28T22:30:00"); // следующая ночь — снова один
    expect(sent).toHaveLength(2);
    await night("2026-12-29T23:30:00", true);
    expect(sent).toHaveLength(2);
    const [c] = await D().select().from(S().contacts).where(eq(S().contacts.phone, `+${thread}`));
    await D().update(S().contacts).set({ unsubscribedAt: new Date() }).where(eq(S().contacts.id, c.id));
    await night("2026-12-30T23:30:00");
    expect(sent).toHaveLength(2);
    // автоответ не снимает «ждёт ответа»
    const [conv] = await D().select().from(S().conversations).where(eq(S().conversations.externalId, thread));
    expect(conv.slaDueAt).not.toBeNull();
  });

  it("латышский клиент получает латышский текст; выключенный автоответ не уходит", async () => {
    ready.on = true;
    await svc.ingestInbound({ business: "polar", channel: "whatsapp", threadId: "37121110002", contact: { phone: "+37121110002", language: "lv" }, text: "Labvakar", externalMessageId: "wa:lv1", at: riga("2026-12-25T23:00:00") });
    expect(sent.at(-1)?.text).toMatch(/Klubs šobrīd ir slēgts/);
    await routing.saveRoutingSettings("polar", { autoReplyOn: false }, owner);
    await svc.ingestInbound({ business: "polar", channel: "whatsapp", threadId: "37121110003", contact: { phone: "+37121110003" }, text: "Привет", externalMessageId: "wa:lv2", at: riga("2026-12-25T23:10:00") });
    expect(sent).toHaveLength(1);
  });
});

describe("смета из переписки", () => {
  it("черновик сметы HomeStory: текст клиента, клиент и заявка привязаны, фото окна из переписки", async () => {
    const r = await wa("homestory", "Римские в спальню: ширина 2,40, высота 1,60");
    if (r.duplicate) throw new Error("dup");
    const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#ccc" } }).png().toBuffer();
    await D().insert(S().messages).values({ conversationId: r.conversation.id, direction: "in", text: "", attachments: [{ url: "https://scontent.cdninstagram.com/okno.jpg", mime: "image" }, { url: "https://evil.example.com/x.jpg", mime: "image" }] });
    const { setChatPhotoFetch, estimateFromConversation } = await import("@/lib/crm/estimate-from-chat");
    const fetched: string[] = [];
    setChatPhotoFetch((async (u: string) => { fetched.push(String(u)); return new Response(png); }) as never);
    const session = { userId: owner, role: "owner", name: "Глеб", job: "owner", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true }, approveLimitCents: null, features: {} } as never;
    try {
      const e = await estimateFromConversation(r.conversation.id, session);
      const [row] = await D().select().from(S().estimates).where(eq(S().estimates.id, e.estimateId));
      expect(row.contactId).toBe(r.contact.id);
      const [lead] = await leadsOf(r.contact.id);
      expect(row.dealId).toBe(lead.dealId);
      expect(row.sourceText).toMatch(/2,40/);
      expect(e.photos).toBe(1);
      expect(fetched).toEqual(["https://scontent.cdninstagram.com/okno.jpg"]);
    } finally { setChatPhotoFetch(null); }
    const p = await wa("polar", "Запись");
    if (p.duplicate) throw new Error("dup");
    await expect(estimateFromConversation(p.conversation.id, session)).rejects.toThrow(/только для HomeStory/);
  });
});
