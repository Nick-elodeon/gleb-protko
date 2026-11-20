/**
 * «Новые заявки» (П4, W2): a new CONTACT from any channel is a lead, with or without a deal; one person is one lead, never contact + deal twice.
 * Production case of 20.11: three new contacts in November, no deals, no payments, the counter said 0.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));

let dbm: typeof import("@/lib/db");
let N: typeof import("@/lib/numbers");
let crm: typeof import("@/lib/crm/service");
const TODAY = "2026-11-20";
const BOTH = { biz: ["polar", "homestory"] as ("polar" | "homestory")[], unassigned: true };
const POLAR = { biz: ["polar"] as ("polar" | "homestory")[], unassigned: false };
const HS = { biz: ["homestory"] as ("polar" | "homestory")[], unassigned: false };
const month = () => N.resolveRange("mtd", TODAY, "today");
const at = (d: string, h = 10) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00+02:00`);

beforeAll(async () => { dbm = await import("@/lib/db"); N = await import("@/lib/numbers"); crm = await import("@/lib/crm/service"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => { await resetDb(); });

async function contact(name: string, o: { businesses?: ("polar" | "homestory")[]; created: string; source?: string }) {
  const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name, businesses: o.businesses ?? ["polar"], createdAt: at(o.created), lastActivityAt: at(o.created), source: (o.source ?? "web") as never }).returning();
  return c;
}
async function deal(c: { id: string }, business: "polar" | "homestory", created: string, source: string | null = null) {
  const [d] = await dbm.db().insert(dbm.schema.deals).values({ business, contactId: c.id, title: "d", stage: "new", source: source as never, createdAt: at(created) }).returning();
  return d;
}

describe("crmLeads: new contacts without deals count", () => {
  it("three November contacts, no deals, no payments: 3 leads (from a form, a Meta lead form, a chat)", async () => {
    await contact("Форма сайта", { created: "2026-11-05", source: "web" });
    await contact("Лид-форма", { businesses: ["homestory"], created: "2026-11-12", source: "meta_lead" });
    await contact("Переписка", { created: "2026-11-19", source: "whatsapp" });
    await contact("Старый клиент", { created: "2026-09-01", source: "altegio" });
    const all = await N.crmLeads(BOTH, month());
    expect(all.value).toBe(3);
    expect((await N.crmLeads(POLAR, month())).value).toBe(2);
    expect((await N.crmLeads(HS, month())).value).toBe(1);
    expect(all.source).toMatch(/новые клиенты/);
  });

  it("contact created TODAY and on the 1st of the month are inside the month", async () => {
    await contact("Сегодня", { created: "2026-11-20" });
    await contact("Первое число", { created: "2026-11-01" });
    expect((await N.crmLeads(BOTH, month())).value).toBe(2);
  });

  it("a contact with no business at all (a form that did not set it) counts for «all», never for a single business", async () => {
    await contact("Без бизнеса", { businesses: [], created: "2026-11-10" });
    expect((await N.crmLeads(BOTH, month())).value).toBe(1);
    expect((await N.crmLeads(POLAR, month())).value).toBe(0);
  });

  it("no double count: a contact with a deal, a conversation and a second deal is ONE person", async () => {
    const c = await contact("Один человек", { created: "2026-11-08" });
    await deal(c, "polar", "2026-11-08", "meta_lead");
    await deal(c, "polar", "2026-11-09", "meta_lead");
    await dbm.db().insert(dbm.schema.conversations).values({ business: "polar", channel: "whatsapp", externalId: "3716", contactId: c.id, status: "open", unread: 1 });
    const r = await N.crmLeads(BOTH, month());
    expect(r.value).toBe(1);
    expect(r.unanswered).toBe(1);
  });

  it("a deal in a month of a contact created earlier does not make a new person; a contact older than its first deal counts on the earlier day", async () => {
    const old = await contact("Давний", { created: "2026-08-01" });
    await deal(old, "polar", "2026-11-10");
    expect((await N.crmLeads(BOTH, month())).value).toBe(0);
    const imported = await contact("Импорт", { created: "2026-11-18" });
    await deal(imported, "polar", "2026-10-02", "meta_lead"); // the lead form was sent in October, loaded later
    expect((await N.crmLeads(BOTH, month())).value).toBe(0);
    expect((await N.crmLeads(BOTH, { ...N.resolveRange("30d", TODAY, "today"), from: "2026-10-01" })).value).toBe(1);
  });

  it("real intake paths: findOrCreateContact (Altegio, form), a chat message; a returning person is not new", async () => {
    const a = await crm.findOrCreateContact("polar", "altegio", { name: "Анна", phone: "+37120000001" });
    await crm.findOrCreateContact("polar", "web", { name: "Борис", email: "b@x.lv" });
    await crm.ingestInbound({ business: "homestory", channel: "whatsapp", threadId: "37120000009", contact: { name: "Вера", phone: "+37120000009" }, text: "Здравствуйте" });
    await crm.findOrCreateContact("polar", "whatsapp", { phone: "+37120000001" }); // Anna writes again: same person
    expect(a.id).toBeTruthy();
    expect((await N.crmLeads(BOTH, N.resolveRange("mtd", new Date().toISOString().slice(0, 10), "today"))).value).toBe(3);
  });

  it("adLeads stay deals with an advertising label: a plain contact is not an ad lead", async () => {
    const c = await contact("Из рекламы", { created: "2026-11-06" });
    await deal(c, "polar", "2026-11-06", "meta_lead");
    await contact("Просто контакт", { created: "2026-11-07" });
    expect((await N.crmLeads(BOTH, month(), { fromAds: true })).value).toBe(1);
    expect((await N.crmLeads(BOTH, month())).value).toBe(2);
  });

  it("the diagnostic list names every new person once and says why (same set as the count)", async () => {
    const c = await contact("С диалогом", { created: "2026-11-08" });
    await dbm.db().insert(dbm.schema.conversations).values({ business: "polar", channel: "instagram", externalId: "ig1", contactId: c.id, status: "open", unread: 0 });
    await contact("Форма", { created: "2026-11-09" });
    const list = await N.newPeopleList(BOTH, month());
    expect(list.map((p) => p.name).sort()).toEqual(["С диалогом", "Форма"]);
    expect(list.find((p) => p.name === "С диалогом")?.channels).toEqual(["instagram"]);
    expect((await N.crmLeads(BOTH, month())).value).toBe(list.length);
  });
});

describe("phrases: a number has its noun", () => {
  it("leads and owed phrases", () => {
    expect(N.leadsPhrase(0)).toBe("0 новых заявок");
    expect(N.leadsPhrase(1)).toBe("1 новая заявка");
    expect(N.leadsPhrase(3)).toBe("3 новые заявки");
    expect(N.leadsPhrase(5)).toBe("5 новых заявок");
    expect(N.clientsOwePhrase(1)).toBe("1 клиент должен");
    expect(N.clientsOwePhrase(2)).toBe("2 клиента должны");
    expect(N.clientsOwePhrase(5)).toBe("5 клиентов должны");
  });
});
