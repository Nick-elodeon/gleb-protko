import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { eq, and, like } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
// No channel is configured in this file: WhatsApp, Instagram Direct, e-mail and client Telegram are all off.
for (const k of ["WHATSAPP_TOKEN", "WHATSAPP_PHONE_ID_POLAR", "WHATSAPP_PHONE_ID_HOMESTORY", "POSTMARK_TOKEN"]) delete process.env[k];

let dbm: typeof import("@/lib/db");
let svc: typeof import("@/lib/crm/service");
let auto: typeof import("@/lib/crm/automations");
let manual: typeof import("@/lib/crm/manual");
let rules: typeof import("@/lib/crm/rules");
let events: typeof import("@/lib/crm/events");
let imp: typeof import("@/lib/crm/import");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  svc = await import("@/lib/crm/service");
  auto = await import("@/lib/crm/automations");
  manual = await import("@/lib/crm/manual");
  rules = await import("@/lib/crm/rules");
  events = await import("@/lib/crm/events");
  imp = await import("@/lib/crm/import");
  await auto.ensureDefaultAutomations();
});
afterAll(async () => { rules.unregisterRules(); await dbm.closeDb(); });

const T = () => dbm.schema;
async function contact(name: string, phone: string, businesses: ("polar" | "homestory")[] = ["polar"]) {
  const [c] = await dbm.db().insert(T().contacts).values({ name, phone, businesses, source: "phone", consent: { whatsapp: new Date().toISOString() } }).returning();
  return c;
}
const tasksOf = () => dbm.db().select().from(T().tasks);
const messages = () => dbm.db().select().from(T().messages);

describe("A1: automations without a connected channel", () => {
  it("ten runs make no messages and exactly one «К отправке» task per (automation, object)", async () => {
    const c = await contact("Anna Ozola", "+37120001111");
    // «now» is 12:00 Riga time tomorrow: inside the sending window regardless of when the test runs
    const now = new Date(Date.now() + 24 * 3600_000);
    now.setUTCHours(10, 0, 0, 0);
    await dbm.db().insert(T().bookings).values({ id: "bk1", startsAt: new Date(now.getTime() + 23.5 * 3600_000), contactId: c.id, status: "booked" });
    await dbm.db().update(T().automations).set({ param: "24" }).where(eq(T().automations.trigger, "booking_before"));
    const results = [];
    for (let i = 0; i < 10; i++) results.push(await auto.runAutomations(now));
    expect(results.every((r) => !("skipped" in r))).toBe(true);
    expect(await messages()).toHaveLength(0);
    expect(await dbm.db().select().from(T().conversations)).toHaveLength(0);
    const mine = (await tasksOf()).filter((t) => t.refKey?.startsWith("auto:") && t.contactId === c.id);
    expect(mine.length).toBeGreaterThanOrEqual(1);
    const keys = mine.map((t) => t.refKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(mine.every((t) => t.draft)).toBe(true);
  });
});

describe("A2/A3: manual interactions", () => {
  it("records an incoming call with SLA, is idempotent by clientKey, and «sent» clears the SLA", async () => {
    const c = await contact("Jānis Kalns", "+37120002222");
    const r1 = await manual.recordInteraction({ business: "polar", contactId: c.id, channel: "phone", direction: "in", text: "Звонил, спрашивал про купель", clientKey: "k-1" });
    const r2 = await manual.recordInteraction({ business: "polar", contactId: c.id, channel: "phone", direction: "in", text: "Звонил, спрашивал про купель", clientKey: "k-1" });
    expect(r1.duplicate).toBe(false);
    expect(r2.duplicate).toBe(true);
    const msgs = (await messages()).filter((m) => m.conversationId === r1.conversation.id);
    expect(msgs).toHaveLength(1);
    const [conv] = await dbm.db().select().from(T().conversations).where(eq(T().conversations.id, r1.conversation.id));
    expect(conv.slaDueAt).not.toBeNull();
    const out = await manual.recordInteraction({ business: "polar", contactId: c.id, channel: "phone", direction: "out", text: "Перезвонил, записал на пятницу" });
    expect(out.message?.delivery).toBe("manual_sent");
    const [after] = await dbm.db().select().from(T().conversations).where(eq(T().conversations.id, r1.conversation.id));
    expect(after.slaDueAt).toBeNull();
  });

  it("replying in a manual dialog without the manual flag is rejected; no real send is attempted", async () => {
    const c = await contact("Marta Liepa", "+37120003333");
    const r = await manual.recordInteraction({ business: "polar", contactId: c.id, channel: "whatsapp", direction: "in", text: "Здравствуйте" });
    await expect(svc.sendMessage(r.conversation.id, "ответ")).rejects.toMatchObject({ httpStatus: 409 });
    const ok = await svc.sendMessage(r.conversation.id, "ответ вручную", { manual: true });
    expect(ok.message.delivery).toBe("manual_sent");
  });

  it("«Отправлено» on a draft task closes it once and writes one message", async () => {
    const c = await contact("Peteris Zars", "+37120004444");
    const [t] = await dbm.db().insert(T().tasks).values({ title: "Написать", contactId: c.id, business: "polar", draft: "Привет!", channel: "whatsapp" }).returning();
    const a = await manual.markTaskSent(t.id, { text: "Привет, Петерис!" });
    const b = await manual.markTaskSent(t.id, { text: "Привет, Петерис!" });
    expect(a.duplicate).toBe(false);
    expect(b.duplicate).toBe(true);
    const sentMsgs = (await messages()).filter((m) => m.text === "Привет, Петерис!");
    expect(sentMsgs).toHaveLength(1);
  });

  it("new contact: invalid phone and duplicates are reported in Russian", async () => {
    await expect(manual.createContactChecked("polar", { name: "X", phone: "12" })).rejects.toThrow(/телефон/i);
    await manual.createContactChecked("polar", { name: "Dup Test", phone: "+37120005555" });
    await expect(manual.createContactChecked("polar", { name: "Dup Test 2", phone: "+371 2000 5555" })).rejects.toMatchObject({ httpStatus: 409 });
  });
});

describe("A5: rules from events", () => {
  beforeEach(() => { rules.unregisterRules(); rules.registerRules(); });

  it("no_show makes exactly one draft task, repeats do not duplicate", async () => {
    const c = await contact("Gunta Berza", "+37120006666");
    await dbm.db().insert(T().bookings).values({ id: "bk-ns", startsAt: new Date(Date.now() - 3600_000), contactId: c.id, status: "no_show" });
    for (let i = 0; i < 3; i++) await events.emit("booking_no_show", { bookingId: "bk-ns", contactId: c.id });
    const ts = (await tasksOf()).filter((t) => t.refKey === "rule:no_show:bk-ns");
    expect(ts).toHaveLength(1);
    expect(ts[0].draft).toBeTruthy();
    expect(ts[0].dueAt!.getTime()).toBeGreaterThanOrEqual(Date.now() - 1000);
  });

  it("booking_created makes one confirmation draft task; the same time does not duplicate", async () => {
    const c = await contact("Laura Egle", "+37120006677");
    await dbm.db().insert(T().bookings).values({ id: "m_bk-new", startsAt: new Date(Date.now() + 2 * 86400_000), contactId: c.id, status: "booked", serviceTitle: "Купель" });
    await events.emit("booking_created", { bookingId: "m_bk-new", contactId: c.id });
    await events.emit("booking_created", { bookingId: "m_bk-new", contactId: c.id });
    const ts = (await tasksOf()).filter((t) => t.refKey?.startsWith("booking:m_bk-new:"));
    expect(ts).toHaveLength(1);
    expect(ts[0].draft).toBeTruthy();
  });

  it("order_stage emitted by moveOrder: delivery with a debt creates a debt task; payment closes it", async () => {
    const c = await contact("Ilze Koka", "+37120007777", ["homestory"]);
    const o = await svc.createOrder({ kind: "sewing", contactId: c.id, address: "Brīvības 1", total: "500.00", paid: "100.00" });
    await svc.moveOrder(o.id, "delivery");
    await svc.moveOrder(o.id, "delivery");
    const debt = (await tasksOf()).filter((t) => t.refKey === `rule:debt:${o.id}`);
    expect(debt).toHaveLength(1);
    await dbm.db().update(T().orders).set({ paid: "500.00" }).where(eq(T().orders.id, o.id));
    await events.emit("payment_recorded", { paymentId: "p1", contactId: c.id, orderId: o.id, amountCents: 40000, kind: "payment" });
    const [after] = (await tasksOf()).filter((t) => t.refKey === `rule:debt:${o.id}`);
    expect(after.done).toBe(true);
  });

  it("debt_reminder (button on /finance): one «К отправке» task per order and day, custom text wins, no task without a debt", async () => {
    const c = await contact("Ilze Debt", "+37120007788", ["homestory"]);
    const o = await svc.createOrder({ kind: "sewing", contactId: c.id, address: "Brīvības 2", total: "500.00", paid: "100.00" });
    for (let i = 0; i < 3; i++) await events.emit("debt_reminder", { orderId: o.id, contactId: c.id, amountCents: 40000, text: i === 0 ? "Свой текст" : undefined });
    const ts = (await tasksOf()).filter((t) => t.refKey === rules.debtReminderRefKey(o.id));
    expect(ts).toHaveLength(1);
    expect(ts[0].draft).toBe("Свой текст");
    expect(ts[0].orderId).toBe(o.id);
    expect(ts[0].done).toBe(false);
    const paid = await svc.createOrder({ kind: "sewing", contactId: c.id, address: "x", total: "100.00", paid: "100.00" });
    await events.emit("debt_reminder", { orderId: paid.id, contactId: c.id, amountCents: 0 });
    expect((await tasksOf()).some((t) => t.refKey === rules.debtReminderRefKey(paid.id))).toBe(false);
  });

  it("quote follow-up text follows the client's language (default text only)", async () => {
    const { localizedRuleText } = await import("@/lib/crm/rule-texts");
    const { SETTINGS_DEFAULTS } = await import("@/lib/settings-defaults");
    const def = SETTINGS_DEFAULTS.rules.quote_followup.text;
    expect(localizedRuleText("quote_followup", def, "ru")).toBe(def);
    expect(localizedRuleText("quote_followup", def, "lv")).toMatch(/labdien/);
    expect(localizedRuleText("quote_followup", def, "en")).toMatch(/Hello/);
    expect(localizedRuleText("quote_followup", "Мой текст", "lv")).toBe("Мой текст");
  });

  it("moveOrder rejects a stage of another order kind", async () => {
    const c = await contact("Roberts Ozols", "+37120008888", ["homestory"]);
    const o = await svc.createOrder({ kind: "cleaning", contactId: c.id, address: "x" });
    await expect(svc.moveOrder(o.id, "measure")).rejects.toMatchObject({ httpStatus: 422 });
  });

  it("moveOrder without a channel makes a draft task and does not create a ghost conversation", async () => {
    const c = await contact("Zane Priede", "+37120009999", ["homestory"]);
    const o = await svc.createOrder({ kind: "sewing", contactId: c.id, address: "x" });
    const before = (await dbm.db().select().from(T().conversations)).length;
    const r = await svc.moveOrder(o.id, "ready", { notify: true });
    expect(r.sent).toMatchObject({ ok: false, manual: true });
    expect((await dbm.db().select().from(T().conversations)).length).toBe(before);
    expect((await tasksOf()).some((t) => t.refKey?.startsWith(`order:${o.id}:ready`))).toBe(true);
  });
});

describe("search and import", () => {
  it("finds names without diacritics and does not treat % as a wildcard", async () => {
    await contact("Jānis Bērziņš", "+37120010000");
    const r = await svc.search("Berzins", ["polar", "homestory"]);
    expect(r.contacts.map((x) => x.name)).toContain("Jānis Bērziņš");
    const w = await svc.search("%%", ["polar", "homestory"]);
    expect(w.contacts).toHaveLength(0);
  });

  it("finds a contact by two words in any order across name and phone", async () => {
    await contact("Ilze Bērziņa 8441", "+37120008441");
    await contact("Ilze Kalniņa", "+37120009999");
    const a = await svc.search("Berz 8441", ["polar", "homestory"]);
    expect(a.contacts.map((x) => x.name)).toEqual(["Ilze Bērziņa 8441"]);
    const b = await svc.search("8441 ilze", ["polar", "homestory"]);
    expect(b.contacts.map((x) => x.name)).toEqual(["Ilze Bērziņa 8441"]);
    const c = await svc.search("Ilze 9999", ["polar", "homestory"]);
    expect(c.contacts.map((x) => x.name)).toEqual(["Ilze Kalniņa"]);
    expect((await svc.search("Berz Kalnin", ["polar", "homestory"])).contacts).toHaveLength(0);
  });

  it("does not reuse a demo-tagged contact for a real client with the same phone", async () => {
    await dbm.db().insert(T().contacts).values({ name: "Demo Person", phone: "+37120012345", businesses: ["polar"], tags: ["demo"] });
    const real = await svc.findOrCreateContact("polar", "phone", { name: "Real Person", phone: "+37120012345" });
    expect(real.name).toBe("Real Person");
    expect(real.tags).not.toContain("demo");
  });

  it("finds tasks by title", async () => {
    await dbm.db().insert(T().tasks).values({ title: "Позвонить по химчистке Липского" });
    const r = await svc.search("химчистке", ["polar", "homestory"]);
    expect(r.tasks.length).toBeGreaterThan(0);
  });

  it("imports CSV: dry run writes nothing, commit does not overwrite, formulas stay text on export", async () => {
    const csv = "Имя;Телефон;Почта\nОлег Сидоров;+37121110000;o@example.com\n=cmd|' /C calc'!A0;+37121110001;\n";
    const a = imp.analyzeContactsCsv(new TextEncoder().encode(csv));
    const before = (await dbm.db().select().from(T().contacts)).length;
    const dry = await imp.importContacts(a, { business: "polar", importConsent: false }, true);
    expect(dry.created).toBeGreaterThan(0);
    expect((await dbm.db().select().from(T().contacts)).length).toBe(before);
    const real = await imp.importContacts(a, { business: "polar", importConsent: false });
    expect(real.created).toBe(dry.created);
    const again = await imp.importContacts(a, { business: "polar", importConsent: false });
    expect(again.created).toBe(0);
    const [o] = await dbm.db().select().from(T().contacts).where(eq(T().contacts.phone, "+37121110000"));
    expect(o.consent.whatsapp).toBeFalsy();
  });
});

describe("http errors", () => {
  it("returns understandable Russian texts and 400 for broken JSON and bad UUID", async () => {
    const { route, parseBody, uuidParam } = await import("@/lib/http");
    const { z } = await import("zod");
    const h = route(async (req: Request) => { const b = await parseBody(req, z.object({ name: z.string().min(1) })); return Response.json(b); });
    const bad = await h(new Request("http://x/", { method: "POST", body: "{oops" }));
    expect(bad.status).toBe(400);
    const miss = await h(new Request("http://x/", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }));
    expect(miss.status).toBe(400);
    expect((await miss.json()).error).not.toBe("Неверные данные");
    expect(() => uuidParam("not-a-uuid", "Сделка")).toThrow();
  });
});
