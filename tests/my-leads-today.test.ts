/** П9 (§3.2): «Мои заявки сегодня» менеджеру HomeStory: новые за сегодня + диалоги, где ждут именно его; без денег и без чужих заявок. */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
let dbm: typeof import("@/lib/db"), L: typeof import("@/lib/crm/my-leads");
const ME = "00000000-0000-4000-8000-0000000000b1";
const COLLEAGUE = "00000000-0000-4000-8000-0000000000b2";
const NOW = new Date();
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
let seq = 0;

beforeAll(async () => { dbm = await import("@/lib/db"); L = await import("@/lib/crm/my-leads"); });
afterAll(async () => { await dbm.closeDb(); });
beforeEach(async () => {
  await resetDb();
  await dbm.db().insert(dbm.schema.users).values([
    { id: ME, email: "me@t.l", name: "Ира", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"] },
    { id: COLLEAGUE, email: "co@t.l", name: "Пётр", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"] },
  ]);
});

async function lead(name: string, o: { biz?: "polar" | "homestory"; createdAgoH?: number; conv?: { assignee?: string | null; waiting?: boolean; status?: "open" | "closed" } | null } = {}) {
  const at = ago(o.createdAgoH ?? 1);
  const biz = o.biz ?? "homestory";
  const [c] = await dbm.db().insert(dbm.schema.contacts).values({ name, businesses: [biz], createdAt: at, lastActivityAt: at } as never).returning();
  if (o.conv) await dbm.db().insert(dbm.schema.conversations).values({
    business: biz, channel: "instagram", externalId: `x${++seq}`, contactId: c.id, status: o.conv.status ?? "open", assigneeId: o.conv.assignee ?? null,
    slaDueAt: o.conv.waiting ? new Date() : null, unread: o.conv.waiting ? 1 : 0, lastPreview: `Привет от ${name}`, lastMessageAt: at,
  });
  return c;
}

describe("myLeadsToday", () => {
  it("новые за сегодня (ничьи и мои) и диалоги, где ждут меня; чужие, вчерашние и чужой бизнес не попадают", async () => {
    // 12 ч назад в Риге может быть «вчера»: берём час назад, как «сегодня» гарантированно, кроме первой минуты суток
    const free = await lead("Новая, никому", { createdAgoH: 0.1, conv: { waiting: true } });
    const mine = await lead("Новая, мне", { createdAgoH: 0.2, conv: { assignee: ME, waiting: true } });
    await lead("Новая, коллеге", { createdAgoH: 0.1, conv: { assignee: COLLEAGUE, waiting: true } });
    await lead("Новая без диалога (форма сайта)", { createdAgoH: 0.1 });
    const old = await lead("Старый клиент, жду ответа мне", { createdAgoH: 24 * 40, conv: { assignee: ME, waiting: true } });
    await lead("Старый клиент, ответили", { createdAgoH: 24 * 40, conv: { assignee: ME, waiting: false } });
    await lead("Старый, никому", { createdAgoH: 24 * 40, conv: { waiting: true } });
    await lead("Новая, но это Polar", { createdAgoH: 0.1, biz: "polar", conv: { waiting: true } });
    await lead("Новая, диалог закрыт, коллеге", { createdAgoH: 0.1, conv: { assignee: COLLEAGUE, status: "closed" } });

    const r = await L.myLeadsToday(ME, ["homestory"], NOW);
    const names = r.items.map((i) => i.name);
    expect(names).toContain("Новая, никому"); expect(names).toContain("Новая, мне"); expect(names).toContain("Старый клиент, жду ответа мне");
    expect(names).toContain("Новая без диалога (форма сайта)");
    expect(names).not.toContain("Новая, коллеге");
    expect(names).not.toContain("Старый клиент, ответили");
    expect(names).not.toContain("Старый, никому");
    expect(names).not.toContain("Новая, но это Polar");
    expect(r.items).toHaveLength(4);
    expect(r.newToday).toBe(3);
    expect(r.waiting).toBe(3);
    const o = r.items.find((i) => i.contactId === old.id)!;
    expect(o).toMatchObject({ isNew: false, waiting: true, mine: true });
    expect(r.items.find((i) => i.contactId === free.id)).toMatchObject({ isNew: true, mine: false, conversationId: expect.any(String) });
    expect(r.items.find((i) => i.contactId === mine.id)).toMatchObject({ mine: true });
    // ждущие первыми
    expect(r.items.slice(0, 3).every((i) => i.waiting)).toBe(true);
    expect(r.items[3].name).toBe("Новая без диалога (форма сайта)");
    expect(JSON.stringify(r)).not.toMatch(/amount|total|ltv|€/);
  });
  it("нет бизнеса или нет заявок: пусто, без ошибок", async () => {
    expect(await L.myLeadsToday(ME, [], NOW)).toEqual({ items: [], newToday: 0, waiting: 0 });
    expect(await L.myLeadsToday(ME, ["homestory"], NOW)).toEqual({ items: [], newToday: 0, waiting: 0 });
  });
  it("карточка рисуется без денег, с глаголом-ссылкой на диалог и честным пустым состоянием", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { createElement } = await import("react");
    const { MyLeadsTodayCard } = await import("@/components/crm/my-leads-today");
    const c = await lead("Анна Берзиня", { createdAgoH: 0.1, conv: { waiting: true } });
    const r = await L.myLeadsToday(ME, ["homestory"], NOW);
    const html = renderToStaticMarkup(createElement(MyLeadsTodayCard, { data: r }));
    expect(html).toContain("Мои заявки сегодня");
    expect(html).toContain("Анна Берзиня"); expect(html).toContain("ждёт ответа");
    expect(html).toContain("1 новый клиент за сегодня, 1 ждёт вашего ответа");
    expect(html).toContain(`/inbox/${r.items[0].conversationId}`);
    expect(html).not.toContain("€");
    void c;
    const empty = renderToStaticMarkup(createElement(MyLeadsTodayCard, { data: { items: [], newToday: 0, waiting: 0 } }));
    expect(empty).toContain("Новых заявок сегодня нет");
  });
});
