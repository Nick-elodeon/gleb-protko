/** Main.dc.html (16.12): чипы /inbox «Новые · Мои · Ждут ответа · Все»; число на чипе = строкам списка под ним. */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db");
let V: typeof import("@/lib/messaging/inbox-views");

let seq = 0;
const ME = "00000000-0000-4000-8000-0000000000aa";
async function person(name: string, conv: { status?: "open" | "closed"; waiting?: boolean; mine?: boolean; lead?: "pending" | "accepted" } | null, business: "polar" | "homestory" = "polar") {
  const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name, businesses: [business] } as never).returning();
  if (!conv) return c;
  const [v] = await dbm.db().insert(dbm.schema.conversations).values({ business, channel: "whatsapp", externalId: `371${++seq}`, contactId: c.id, status: conv.status ?? "open", slaDueAt: conv.waiting ? new Date() : null, unread: conv.waiting ? 1 : 0, assigneeId: conv.mine ? ME : null }).returning();
  if (conv.lead) {
    const [d] = await dbm.db().insert(dbm.schema.deals).values({ business, contactId: c.id, title: name, stage: "polar_booking:new" }).returning();
    await dbm.db().insert(dbm.schema.inboxLeads).values({ dealId: d.id, business, conversationId: v.id, contactId: c.id, status: conv.lead });
  }
  return c;
}

beforeAll(async () => { dbm = await import("@/lib/db"); V = await import("@/lib/messaging/inbox-views"); await resetDb(); });
afterAll(async () => { await dbm.closeDb(); });

describe("inbox chips", () => {
  it("четыре чипа в нужном порядке", () => {
    expect(V.INBOX_VIEWS.map((v) => v.key)).toEqual(["new", "mine", "unread", "all"]);
    expect(V.INBOX_VIEWS.map((v) => v.label)).toEqual(["Новые", "Мои", "Ждут ответа", "Все"]);
    expect(V.isInboxView("new")).toBe(true);
    expect(V.isInboxView("open")).toBe(false);
  });

  it("числа = строкам списка: «Новые» — заявки «ждёт Принять», «Мои» — мои открытые, «Ждут ответа», «Все» с закрытыми", async () => {
    await person("Новая заявка", { waiting: true, lead: "pending" });
    await person("Принятая, ждёт ответа, моя", { waiting: true, lead: "accepted", mine: true });
    await person("Закрытая с заявкой", { status: "closed", lead: "pending" });
    await person("Давний клиент", { waiting: false });
    const chips = await V.inboxChipCounts(["polar"], ME);
    expect(chips).toEqual({ new: 1, mine: 1, unread: 2, all: 4 });
    const cv = dbm.schema.conversations;
    for (const v of V.INBOX_VIEWS) {
      const rows = await dbm.db().select({ id: cv.id }).from(cv).where(and(...V.viewConds(v.key, ["polar"], ME)));
      expect(rows.length).toBe(chips[v.key]);
    }
    expect(V.defaultView(chips)).toBe("new");
  });

  it("чужой бизнес не попадает в числа", async () => {
    expect(await V.inboxChipCounts(["homestory"], ME)).toEqual({ new: 0, mine: 0, unread: 0, all: 0 });
  });
});
