/** Экраны 16.12: «Входящие» (чипы, строка с заявкой, карточка заявки, «Передать другому», смета), «Заявки», «Не распределено», «Распределение». */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { useTestEnv, resetDb } from "./setup-db";
useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: new Proxy({}, { get: (_t, k) => String(k) }), enqueue: vi.fn(), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, refresh: () => {} }), usePathname: () => "/", useSearchParams: () => new URLSearchParams(), notFound: () => { throw new Error("404"); }, redirect: () => { throw new Error("redirect"); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }), headers: async () => new Headers() }));
vi.mock("@/lib/scope", async (o) => ({ ...(await o<typeof import("@/lib/scope")>()), getScope: async () => "all" }));
let uid = "";
vi.mock("@/lib/auth", async (o) => ({ ...(await o<typeof import("@/lib/auth")>()), getSession: async () => ({ userId: uid, role: "owner", job: "owner", name: "Глеб", businesses: ["polar", "homestory"], flags: { finance: true, health: true, export: true, approve: true }, features: {} }) }));

let convId = "";
describe("экраны входящих и заявок", () => {
  beforeAll(async () => {
    await resetDb();
    const { db, schema } = await import("@/lib/db");
    const [o] = await db().insert(schema.users).values({ email: "o@t.l", name: "Глеб", passwordHash: "x", role: "owner", job: "owner" }).returning(); uid = o.id;
    await db().insert(schema.users).values({ email: "a@t.l", name: "Анна Б.", passwordHash: "x", role: "manager", job: "manager", businesses: ["homestory"] });
    const svc = await import("@/lib/crm/service");
    const r = await svc.ingestInbound({ business: "homestory", channel: "whatsapp", threadId: "37120001234", contact: { name: "Илзе Берзиня", phone: "+37120001234" }, text: "Римские в спальню и тюль, карниз тоже ваш", externalMessageId: "wa:s1" });
    if (r.duplicate) throw new Error("dup");
    convId = r.conversation.id;
    await svc.ingestInbound({ business: "polar", channel: "whatsapp", threadId: "37120005678", contact: { name: "Мартиньш", phone: "+37120005678" }, text: "Можно на субботу двоих?", externalMessageId: "wa:s2" });
    await db().insert(schema.unroutedMessages).values({ channel: "whatsapp", accountId: "X", threadId: "371", text: "Привет", externalMessageId: "wa:u1" });
  });

  it("«Входящие»: четыре чипа, строка «Новая заявка» и услуга, карточка заявки, «Передать другому», «Сделать смету из переписки», «Не распределено»", async () => {
    const { InboxView } = await import("@/components/inbox/view");
    const list = renderToStaticMarkup(await InboxView({ sp: {} }));
    for (const s of ["Новые", "Мои", "Ждут ответа", "Все", "Новая заявка", "Заказ", "Запись", "Не распределено: 1"]) expect(list, s).toContain(s);
    const one = renderToStaticMarkup(await InboxView({ selectedId: convId, sp: { view: "new" } }));
    for (const s of ["ИИ · разбор переписки", "Похоже на заявку", "римские", "Принять", "Изменить", "Не заявка", "Передать другому", "Сделать смету из переписки", "Анна Б."]) expect(one, s).toContain(s);
  });

  it("«Заявки»: вкладки услуг по бизнесам, этапы «Заказа», чипы изделий, «ИИ предложил · ждёт «Принять»»; Polar и «Не заявка»", async () => {
    const { default: Leads } = await import("@/app/(app)/crm/leads/page");
    const hs = renderToStaticMarkup(await Leads({ searchParams: Promise.resolve({}) }));
    for (const s of ["Заявки", "HomeStory", "Polar", "Заказ", "Химчистка", "Абонемент", "Аренда купели", "Не заявка", "Новая", "Замер назначен", "Смета отправлена", "Пошив / заказ у поставщика", "Монтаж",
      "Все изделия", "жалюзи/рулонные/плиссе", "ИИ предложил · ждёт «Принять»", "Илзе Берзиня", "Разобрать"]) expect(hs, s).toContain(s);
    const polar = renderToStaticMarkup(await Leads({ searchParams: Promise.resolve({ s: "polar:booking" }) }));
    expect(polar).toContain("Мартиньш");
    expect(polar).not.toContain("Все изделия");
    renderToStaticMarkup(await Leads({ searchParams: Promise.resolve({ s: "not_lead" }) }));
    renderToStaticMarkup(await Leads({ searchParams: Promise.resolve({ s: "homestory:order", k: "roman", late: "1", o: "none" }) }));
  });

  it("«Не распределено» и «Распределение» (владелец)", async () => {
    const { default: Unrouted } = await import("@/app/(app)/inbox/unrouted/page");
    const u = renderToStaticMarkup(await Unrouted());
    for (const s of ["Не распределено", "В HomeStory", "В Polar", "Убрать", "Привет"]) expect(u, s).toContain(s);
    const { default: Routing } = await import("@/app/(app)/settings/routing/page");
    const r = renderToStaticMarkup(await Routing());
    for (const s of ["Распределение", "HomeStory", "Polar Recovery Club", "Рабочие часы", "ответим утром"]) expect(r, s).toContain(s);
  });
});
