/** П9: чипы /inbox «Новые заявки · Ждут ответа · Все» (03-spec §10.2): «Новые» = те же люди, что считает crmLeads (lib/numbers). */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db");
let V: typeof import("@/lib/messaging/inbox-views");
let N: typeof import("@/lib/numbers");

const NOW = new Date();
const daysAgo = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
let seq = 0;
async function person(name: string, createdAt: Date, conv: { status?: "open" | "closed"; waiting?: boolean } | null) {
  const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name, businesses: ["polar"], createdAt, lastActivityAt: createdAt } as never).returning();
  if (conv) await dbm.db().insert(dbm.schema.conversations).values({ business: "polar", channel: "whatsapp", externalId: `371${++seq}`, contactId: c.id, status: conv.status ?? "open", slaDueAt: conv.waiting ? new Date() : null, unread: conv.waiting ? 1 : 0 }).returning();
  return c;
}

beforeAll(async () => { dbm = await import("@/lib/db"); V = await import("@/lib/messaging/inbox-views"); N = await import("@/lib/numbers"); await resetDb(); });
afterAll(async () => { await dbm.closeDb(); });

describe("inbox chips", () => {
  it("три чипа в нужном порядке", () => {
    expect(V.INBOX_VIEWS_V2.map((v) => v.label)).toEqual(["Новые заявки", "Ждут ответа", "Все"]);
    expect(V.isViewV2("new")).toBe(true);
    expect(V.isViewV2("open")).toBe(false);
  });

  it("«Новые заявки»: число на чипе = строкам списка (открытые диалоги новых людей); остальные новые — «без переписки»", async () => {
    const fresh = await person("Новый с вопросом", daysAgo(1), { waiting: true });
    await person("Новый, диалог закрыт", daysAgo(2), { status: "closed" });
    await person("Давний клиент", daysAgo(40), { waiting: false });
    await person("Давний, ждёт ответа", daysAgo(50), { waiting: true });

    const chips = await V.inboxChipCounts(["polar"], NOW);
    const leads = await N.crmLeads({ biz: ["polar"], unassigned: false }, V.newLeadsRange(NOW));
    expect(leads.value).toBe(2); // два новых человека за период («Сегодня»)
    expect(chips.leads.value).toBe(leads.value);
    expect(chips.new).toBe(1); // а строка в списке одна: у второго диалог закрыт (аудит w6: чип = числу строк)
    expect(chips.newNoDialog).toBe(1);
    expect(chips.unread).toBe(2); // ждут ответа: «Новый с вопросом» и «Давний, ждёт ответа»
    expect(chips.all).toBe(4); // «Все» показывает и закрытые диалоги: число = строкам списка

    const cv = dbm.schema.conversations;
    const rows = await dbm.db().select({ contactId: cv.contactId }).from(cv)
      .where(and(inArray(cv.business, ["polar"]), ne(cv.status, "closed"), sql`${cv.contactId} in ${V.newPeopleIds(["polar"], V.newLeadsRange(NOW))}`));
    expect(rows.map((r) => r.contactId)).toEqual([fresh.id]);
  });

  it("чужой бизнес не попадает в числа", async () => {
    const chips = await V.inboxChipCounts(["homestory"], NOW);
    expect(chips).toMatchObject({ new: 0, unread: 0, all: 0 });
  });

  it("«Новые заявки» = «Сегодня»: то же число и те же люди (форма сайта без сделки, лид Meta, старый лид после импорта)", async () => {
    const hs = async (name: string, createdAt: Date, o: { deal?: Date; conv?: boolean } = {}) => {
      const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name, businesses: ["homestory"], createdAt, lastActivityAt: createdAt } as never).returning();
      if (o.deal) await dbm.db().insert(dbm.schema.deals).values({ contactId: c.id, business: "homestory", title: name, stage: "hs:new", createdAt: o.deal } as never);
      if (o.conv) await dbm.db().insert(dbm.schema.conversations).values({ business: "homestory", channel: "instagram", externalId: `ig${++seq}`, contactId: c.id, status: "open", slaDueAt: new Date(), unread: 1 });
      return c;
    };
    const form = await hs("Форма сайта, без сделки", daysAgo(2));
    const meta = await hs("Лид Meta", daysAgo(1), { deal: daysAgo(1), conv: true });
    await hs("Импорт: контакт старый, сделка сегодня", daysAgo(90), { deal: NOW });
    await hs("Старый клиент пишет сегодня", daysAgo(60), { conv: true });

    const chips = await V.inboxChipCounts(["homestory"], NOW);
    const session = { userId: "00000000-0000-4000-8000-0000000000aa", role: "owner", name: "Глеб", job: "owner", businesses: ["homestory"], flags: { finance: true, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
    const today = (await import("@/lib/time")).ymd(NOW);
    const line = await N.ownerLine(session, today, { business: "homestory" });
    expect(chips.new).toBe(1); // строка списка одна: «Лид Meta» (у формы сайта нет диалога)
    expect(line.leads?.value).toBe(2); // «Сегодня» считает людей
    expect(chips.leads.value).toBe(line.leads?.value); // то же число людей у инбокса…
    expect(chips.newNoDialog).toBe(1); // …и отдельной строкой «без переписки»: форма сайта не теряется
    const people = await N.newPeopleList({ biz: ["homestory"], unassigned: false }, V.newLeadsRange(NOW));
    expect(people.map((p) => p.id).sort()).toEqual([form.id, meta.id].sort());
    // «ждут ответа» на «Сегодня» считает тех же новых людей, у кого диалог ждёт
    expect(line.leads?.unanswered).toBe(1);
  });
});
