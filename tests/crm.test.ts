import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
process.env.WHATSAPP_TOKEN = "WA";
process.env.WHATSAPP_PHONE_ID_HOMESTORY = "PHONE_HS";
process.env.WHATSAPP_PHONE_ID_POLAR = "PHONE_POLAR";
process.env.META_APP_SECRET = "appsecret";
process.env.META_PAGE_ID_HOMESTORY = "PAGE_HS";
process.env.META_ADS_ACCESS_TOKEN = "ADS";

vi.mock("@/lib/queue", () => ({ Q: { syncBookings: "sync-bookings", generatePost: "generate-post" }, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

const sent: { url: string; body: Record<string, unknown> }[] = [];
let failNext = false;
async function fakeFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = String(input);
  if (url.includes("graph.facebook.com") && url.includes("leadgen") === false && (init?.method ?? "GET") === "GET") {
    return new Response(JSON.stringify({ field_data: [{ name: "full_name", values: ["Rūta Lapa"] }, { name: "phone_number", values: ["+37120000001"] }], campaign_name: "HS | Химчистка" }));
  }
  sent.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
  if (failNext) { failNext = false; return new Response(JSON.stringify({ error: { message: "Re-engagement message", code: 131047 } }), { status: 400 }); }
  return new Response(JSON.stringify({ messages: [{ id: `wamid.${sent.length}` }] }));
}

let svc: typeof import("@/lib/crm/service");
let hooks: typeof import("@/lib/crm/webhooks");
let dbm: typeof import("@/lib/db");

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetDb();
  (await import("@/lib/crm/channels")).setChannelFetch(fakeFetch as typeof fetch);
  hooks = await import("@/lib/crm/webhooks");
  hooks.setWebhookFetch(fakeFetch as typeof fetch);
  svc = await import("@/lib/crm/service");
});
afterAll(async () => { await dbm.closeDb(); });

const waPayload = (from: string, id: string, text: string, phone = "PHONE_HS") => ({
  object: "whatsapp_business_account",
  entry: [{ id: "WABA", changes: [{ field: "messages", value: { metadata: { phone_number_id: phone }, contacts: [{ wa_id: from, profile: { name: "Ольга" } }], messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }],
});

describe("inbox", () => {
  it("WhatsApp inbound creates contact + conversation, is idempotent, and links by phone", async () => {
    await hooks.handleMeta(waPayload("37126677120", "m1", "Нужны шторы"));
    await hooks.handleMeta(waPayload("37126677120", "m1", "Нужны шторы")); // redelivery
    await hooks.handleMeta(waPayload("37126677120", "m2", "3 окна"));
    const convs = await dbm.db().select().from(dbm.schema.conversations);
    expect(convs).toHaveLength(1);
    expect(convs[0].unread).toBe(2);
    expect(convs[0].business).toBe("homestory");
    const msgs = await dbm.db().select().from(dbm.schema.messages);
    expect(msgs).toHaveLength(2);
    const [c] = await dbm.db().select().from(dbm.schema.contacts);
    expect(c.phone).toBe("+37126677120");
    // the same person writes to Polar: one contact, two businesses
    await hooks.handleMeta(waPayload("37126677120", "m3", "А купель свободна?", "PHONE_POLAR"));
    const all = await dbm.db().select().from(dbm.schema.contacts);
    expect(all).toHaveLength(1);
    expect(all[0].businesses.sort()).toEqual(["homestory", "polar"]);
  });

  it("reply is sent via WhatsApp; a failed delivery is stored with the reason", async () => {
    const [conv] = await dbm.db().select().from(dbm.schema.conversations).where(eq(dbm.schema.conversations.business, "homestory"));
    const r = await svc.sendMessage(conv.id, "Здравствуйте! Когда удобно приехать?", { authorId: "00000000-0000-4000-8000-000000000001" });
    expect(r.message.delivery).toBe("sent");
    expect(sent.at(-1)?.url).toContain("/PHONE_HS/messages");
    expect(sent.at(-1)?.body).toMatchObject({ to: "37126677120", text: { body: "Здравствуйте! Когда удобно приехать?" } });
    const [after] = await dbm.db().select().from(dbm.schema.conversations).where(eq(dbm.schema.conversations.id, conv.id));
    expect(after.unread).toBe(0);
    failNext = true;
    const f = await svc.sendMessage(conv.id, "второе");
    expect(f.message.delivery).toBe("failed");
    expect(f.message.error).toMatch(/Re-engagement/);
    const note = await svc.sendMessage(conv.id, "внутренняя заметка", { note: true });
    expect(note.message.direction).toBe("note");
    expect(sent.at(-1)?.body).not.toMatchObject({ text: { body: "внутренняя заметка" } });
  });

  it("rejects Meta webhooks with a bad signature", () => {
    const raw = JSON.stringify({ a: 1 });
    expect(hooks.verifyMetaSignature(raw, "sha256=" + createHmac("sha256", "appsecret").update(raw).digest("hex"))).toBe(true);
    expect(hooks.verifyMetaSignature(raw, "sha256=" + "0".repeat(64))).toBe(false);
    expect(hooks.verifyMetaSignature(raw, null)).toBe(false);
  });
});

describe("leads, orders, campaigns", () => {
  it("Meta lead form → contact, HomeStory deal and a 15-minute call task", async () => {
    await hooks.handleMeta({ object: "page", entry: [{ id: "PAGE_HS", changes: [{ field: "leadgen", value: { leadgen_id: "L1", page_id: "PAGE_HS" } }] }] });
    const [deal] = await dbm.db().select().from(dbm.schema.deals).where(eq(dbm.schema.deals.source, "meta_lead"));
    expect(deal.business).toBe("homestory");
    expect(deal.stage).toBe("hs_sewing:lead");
    expect(deal.campaign).toBe("HS | Химчистка");
    const [task] = await dbm.db().select().from(dbm.schema.tasks).where(eq(dbm.schema.tasks.dealId, deal.id));
    expect(task.title).toMatch(/Позвонить: Rūta Lapa/);
    expect(task.dueAt!.getTime() - Date.now()).toBeLessThan(16 * 60_000);
  });

  it("order numbers increase; moving to «ready» messages the client with the template", async () => {
    const [c] = await dbm.db().select().from(dbm.schema.contacts).where(eq(dbm.schema.contacts.phone, "+37126677120"));
    const a = await svc.createOrder({ kind: "sewing", contactId: c.id, address: "Brīvības 1" });
    const b = await svc.createOrder({ kind: "cleaning", contactId: c.id, address: "Brīvības 1" });
    expect(b.number).toBe(a.number + 1);
    const before = sent.length;
    const r = await svc.moveOrder(a.id, "ready", { notify: true });
    expect(r.order.stage).toBe("ready");
    expect(r.sent?.ok).toBe(true);
    expect(sent.length).toBe(before + 1);
    expect(String((sent.at(-1)!.body as { text: { body: string } }).text.body)).toMatch(/шторы готовы/);
    const silent = await svc.moveOrder(b.id, "in_work");
    expect(silent.sent).toBeNull();
  });

  it("deal lost requires a reason", async () => {
    const [d] = await dbm.db().select().from(dbm.schema.deals);
    await expect(svc.moveDeal(d.id, { status: "lost" })).rejects.toThrow(/причину/);
    const lost = await svc.moveDeal(d.id, { status: "lost", lostReason: "Дорого" });
    expect(lost.status).toBe("lost");
  });

  it("marketing segment only includes contacts with consent", async () => {
    const x = await svc.findOrCreateContact("polar", "phone", { name: "Без согласия", phone: "+37120000009" });
    const y = await svc.findOrCreateContact("polar", "phone", { name: "С согласием", phone: "+37120000010" });
    await dbm.db().update(dbm.schema.contacts).set({ consent: { whatsapp: new Date().toISOString() } }).where(eq(dbm.schema.contacts.id, y.id));
    const list = await svc.segmentContacts("polar", {}, "whatsapp");
    const ids = list.map((c) => c.id);
    expect(ids).toContain(y.id);
    expect(ids).not.toContain(x.id);
  });

  it("campaign sends once per person even if triggered twice", async () => {
    const [c] = await dbm.db().insert(dbm.schema.campaigns).values({ business: "polar", name: "Тест", channel: "whatsapp", segment: {}, text: "{имя}, привет" }).returning();
    const before = sent.length;
    const [a, b] = await Promise.all([svc.sendCampaign(c.id), svc.sendCampaign(c.id)]);
    const delivered = sent.length - before;
    expect(delivered).toBe(1); // one consenting Polar contact
    expect([a.status, b.status]).toContain("sent");
    await svc.sendCampaign(c.id);
    expect(sent.length - before).toBe(1);
  });

  it("order move: same stage twice sends one message; missing date blocks {дата}", async () => {
    const [c] = await dbm.db().select().from(dbm.schema.contacts).where(eq(dbm.schema.contacts.phone, "+37126677120"));
    const o = await svc.createOrder({ kind: "cleaning", contactId: c.id, address: "x" });
    const before = sent.length;
    await svc.moveOrder(o.id, "ready", { notify: true });
    await svc.moveOrder(o.id, "ready", { notify: true });
    expect(sent.length - before).toBe(1);
    const r = await svc.moveOrder(o.id, "delivery", { notify: true }); // no delivery date set
    expect(r.sent?.ok).toBe(false);
    expect(sent.length - before).toBe(1);
  });

  it("automated sends do not clear the unanswered state", async () => {
    await hooks.handleMeta(waPayload("37120000555", "m9", "Вопрос без ответа", "PHONE_POLAR"));
    const [conv] = await dbm.db().select().from(dbm.schema.conversations).where(eq(dbm.schema.conversations.externalId, "37120000555"));
    await svc.sendMessage(conv.id, "Напоминание", { actor: "automation" });
    const [after] = await dbm.db().select().from(dbm.schema.conversations).where(eq(dbm.schema.conversations.id, conv.id));
    expect(after.unread).toBe(1);
    expect(after.slaDueAt).not.toBeNull();
  });
});

