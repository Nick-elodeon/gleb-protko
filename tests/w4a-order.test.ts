/**
 * Wave 4, package 4A: `/o/<token>` статус заказа (таймлайн, фото только с отметкой «показать клиенту», вопрос) и `/measure/<token>`
 * (окна замера + адрес → задача менеджеру). Одинаковый 410, токен не в базе.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { useTestEnv } from "./setup-db";
import { resetEngineDb } from "./engine-setup";

useTestEnv();
delete process.env.ENGINE_INLINE;
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn(), useWorkerBoss: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set() {}, delete() {} }),
  headers: async () => new Headers({ "user-agent": "Mozilla/5.0 (iPhone)", "x-nonce": "test-nonce" }),
}));

let dbm: typeof import("@/lib/db");
let L: typeof import("@/lib/links");
let mut: typeof import("@/lib/mutate");
let mw: typeof import("@/middleware");
let E: typeof import("@/lib/engine");
let notify: typeof import("@/lib/notify");
let TL: typeof import("@/lib/orders-public/timeline");
let M: typeof import("@/lib/orders-public/measure");
let OL: typeof import("@/lib/orders-public/links");
let files: typeof import("@/lib/files/attachments");
let orderPage: typeof import("@/app/(public)/o/[token]/page");
let orderQuestion: typeof import("@/app/(public)/o/[token]/question/route");
let photoRoute: typeof import("@/app/(public)/o/[token]/photo/[id]/route");
let measurePage: typeof import("@/app/(public)/measure/[token]/page");
let measureSubmit: typeof import("@/app/(public)/measure/[token]/submit/route");

const T = () => dbm.schema;
const D = () => dbm.db();
const SYS = { kind: "system" } as const;
let ownerId = "", managerId = "", n = 0;

const get = (path: string) => new NextRequest(`https://polar.example.com${path}`);
const form = (path: string, body: Record<string, string | string[]>, ip = "10.3.0.1") => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) for (const x of Array.isArray(v) ? v : [v]) p.append(k, x);
  return new Request(`https://polar.example.com${path}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": ip, "sec-fetch-site": "same-origin" }, body: p.toString() });
};
const tctx = (token: string) => ({ params: Promise.resolve({ token }) });
const pctx = (token: string, id: string) => ({ params: Promise.resolve({ token, id }) });
const events = (name: string) => D().select().from(T().domainEvents).where(eq(T().domainEvents.name, name));
const render = async (el: unknown) => renderToStaticMarkup(el as never).replace(/[  ]/g, " ");

async function mkOrder(over: Partial<typeof dbm.schema.orders.$inferInsert> = {}) {
  n++;
  const [c] = await D().insert(T().contacts).values({ name: `Анна Берзиня ${n}`, phone: "+37129990000", email: "anna.secret@example.com", address: "Секретная улица 7-13", businesses: ["homestory"] }).returning();
  const [o] = await D().insert(T().orders).values({ number: 8000 + n, kind: "sewing", contactId: c.id, address: "", note: "ВНУТРЕННЯЯ ЗАМЕТКА", assigneeId: managerId, ...over }).returning();
  return { c, o };
}
const mkLink = (purpose: "order" | "measure", orderId: string, over: Partial<Parameters<typeof L.createLink>[1]> = {}) =>
  mut.withTx((tx) => L.createLink(tx, { purpose, ref: { type: "order", id: orderId }, business: "homestory", ...over }, SYS));

async function mkPhoto(orderId: string, visible: boolean) {
  const buf = await sharp({ create: { width: 40, height: 30, channels: 3, background: "#3d6b52" } }).png().toBuffer();
  const { attachment } = await files.storeAttachment({ buf, name: "okno.png", mime: "image/png", entity: { type: "order", id: orderId }, userId: managerId, label: visible ? "Окно готово" : "Внутреннее" });
  if (visible) await D().update(T().attachments).set({ clientVisible: true }).where(eq(T().attachments.id, attachment.id));
  return attachment;
}

beforeAll(async () => {
  dbm = await import("@/lib/db");
  await resetEngineDb();
  L = await import("@/lib/links");
  mut = await import("@/lib/mutate");
  mw = await import("@/middleware");
  E = await import("@/lib/engine");
  notify = await import("@/lib/notify");
  notify.setDeliver(async () => undefined);
  TL = await import("@/lib/orders-public/timeline");
  M = await import("@/lib/orders-public/measure");
  OL = await import("@/lib/orders-public/links");
  files = await import("@/lib/files/attachments");
  orderPage = await import("@/app/(public)/o/[token]/page");
  orderQuestion = await import("@/app/(public)/o/[token]/question/route");
  photoRoute = await import("@/app/(public)/o/[token]/photo/[id]/route");
  measurePage = await import("@/app/(public)/measure/[token]/page");
  measureSubmit = await import("@/app/(public)/measure/[token]/submit/route");
  await E.ensureEngineRules();
  const [u] = await D().insert(T().users).values({ email: "owner@test", name: "Глеб", passwordHash: "x", role: "owner" }).returning();
  ownerId = u.id;
  const [m] = await D().insert(T().users).values({ email: "anna@test", name: "Анна Менеджер", passwordHash: "x", role: "manager" }).returning();
  managerId = m.id;
});
beforeEach(async () => {
  await D().execute(sql`truncate client_links, rate_limits, domain_events, audit_log, notifications, tasks, comments, activities, attachments, assets, automation_runs restart identity cascade`);
});
afterAll(async () => {
  await D().execute(sql`truncate automation_rules, automation_runs`);
  await dbm.closeDb();
});

describe("таймлайн (чистая функция)", () => {
  const base = { createdAt: new Date("2026-11-01T10:00:00Z"), measureAt: null, pickupAt: null, dueAt: null, deliveryAt: null, completedAt: null } as const;
  it("пошив: принят → замер → предложение → пошив → готово → доставка; текущий этап по внутреннему", () => {
    const tl = TL.buildTimeline({ ...base, kind: "sewing", stage: "in_work", dueAt: new Date("2026-11-19T10:00:00Z") });
    expect(tl.steps.map((s) => s.label)).toEqual(["Заказ принят", "Замер", "Предложение и предоплата", "Пошив", "Готово", "Доставка и монтаж"]);
    expect(tl.steps.map((s) => s.state)).toEqual(["done", "done", "done", "current", "todo", "todo"]);
    expect(tl.currentLabel).toBe("Пошив");
    expect(tl.steps[3].when).toMatchObject({ label: "Ожидаем к" });
  });
  it("химчистка: забор вместо замера; prepaid/quote сворачиваются в «Предложение»", () => {
    expect(TL.buildTimeline({ ...base, kind: "cleaning", stage: "pickup", pickupAt: new Date() }).steps.map((s) => s.label)).toEqual(["Заказ принят", "Забираем вещи", "Чистка", "Готово", "Доставка"]);
    expect(TL.buildTimeline({ ...base, kind: "sewing", stage: "prepaid" }).currentLabel).toBe("Предложение и предоплата");
  });
  it("закрыт — всё готово; отменён — без текущего этапа", () => {
    const done = TL.buildTimeline({ ...base, kind: "sewing", stage: "done", completedAt: new Date() });
    expect(done.finished).toBe(true);
    expect(done.steps.every((s) => s.state === "done")).toBe(true);
    const c = TL.buildTimeline({ ...base, kind: "sewing", stage: "cancelled" });
    expect(c.cancelled).toBe(true);
    expect(c.steps.every((s) => s.state === "todo")).toBe(true);
  });
});

describe("/o/<token>", () => {
  it("одинаковый 410: выдуманный, чужого назначения, просроченный, отозванный", async () => {
    const { o } = await mkOrder();
    const ok = await mkLink("order", o.id);
    const foreign = await mkLink("measure", o.id);
    const expired = await mkLink("order", o.id, { expiresAt: new Date(Date.now() - 1000) });
    const revoked = await mkLink("order", o.id);
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const bodies = new Set<string>();
    for (const tk of [L.newLinkToken(), foreign.token, expired.token, revoked.token]) {
      const res = await mw.middleware(get(`/o/${tk}`));
      expect(res.status).toBe(410);
      bodies.add(await res.text());
      const q = await orderQuestion.POST(form(`/o/${tk}/question`, { text: "когда?" }), tctx(tk));
      expect(q.status).toBe(410);
      bodies.add(await q.text());
      const ph = await photoRoute.GET(new Request(`https://polar.example.com/o/${tk}/photo/${crypto.randomUUID()}`), pctx(tk, crypto.randomUUID()));
      expect(ph.status).toBe(410);
      bodies.add(await ph.text());
    }
    expect(bodies.size).toBe(1);
    expect((await mw.middleware(get(`/o/${ok.token}`))).status).toBe(200);
  });

  it("страница: этапы, даты, первое имя; без адреса, телефона, почты, заметки и денег; без JS; считает просмотр", async () => {
    const { o } = await mkOrder({ stage: "in_work", dueAt: new Date(Date.now() + 5 * 86400_000), measureAt: new Date(Date.now() - 5 * 86400_000), address: "Секретная улица 7-13", total: "999.00", paid: "123.00" });
    const l = await mkLink("order", o.id);
    const html = await render(await orderPage.default({ params: Promise.resolve({ token: l.token }), searchParams: Promise.resolve({}) }));
    expect(html).toContain(`Заказ №${o.number}`);
    expect(html).toContain("Пошив");
    expect(html).toContain("Замер");
    expect(html).toContain("Ожидаем к");
    expect(html).toContain("Анна");
    expect(html).not.toMatch(/Секретная|anna\.secret|37129990000|ВНУТРЕННЯЯ|999|123,00/);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("Фото по заказу"); // нет фото с отметкой
    const [row] = await D().select().from(T().clientLinks).where(eq(T().clientLinks.id, l.id));
    expect(row.views).toBe(1);
  });

  it("фото: на странице и в route только с «показать клиенту»; чужого заказа и приватный файл не отдаются", async () => {
    const a = await mkOrder(), b = await mkOrder();
    const shown = await mkPhoto(a.o.id, true), hidden = await mkPhoto(a.o.id, false), foreign = await mkPhoto(b.o.id, true);
    const l = await mkLink("order", a.o.id);
    const html = await render(await orderPage.default({ params: Promise.resolve({ token: l.token }), searchParams: Promise.resolve({}) }));
    expect(html).toContain(`/o/${l.token}/photo/${shown.id}`);
    expect(html).not.toContain(hidden.id);
    expect(html).not.toContain(foreign.id);
    expect(html).toContain("Окно готово");
    const get1 = (id: string, q = "") => photoRoute.GET(new Request(`https://polar.example.com/o/${l.token}/photo/${id}${q}`), pctx(l.token, id));
    const ok = await get1(shown.id);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(ok.headers.get("cache-control")).toContain("no-store");
    expect(ok.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await ok.arrayBuffer()).subarray(1, 4).toString()).toBe("PNG");
    expect((await get1(shown.id, "?thumb=1")).status).toBe(200);
    expect((await get1(hidden.id)).status).toBe(404);
    expect((await get1(foreign.id)).status).toBe(404);
    expect((await get1("not-a-uuid")).status).toBe(404);
    // снять отметку или удалить файл — клиент больше не видит
    await D().update(T().attachments).set({ clientVisible: false }).where(eq(T().attachments.id, shown.id));
    expect((await get1(shown.id)).status).toBe(404);
    await D().update(T().attachments).set({ clientVisible: true, deletedAt: new Date() }).where(eq(T().attachments.id, shown.id));
    expect((await get1(shown.id)).status).toBe(404);
  });

  it("вопрос по заказу → комментарий в заказе + событие + уведомление ответственному и владельцу", async () => {
    const { o } = await mkOrder();
    const l = await mkLink("order", o.id);
    const res = await orderQuestion.POST(form(`/o/${l.token}/question`, { text: "Когда привезёте?", name: "Анна" }), tctx(l.token));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/o/${l.token}?sent=question`);
    const cs = await D().select().from(T().comments).where(eq(T().comments.entityId, o.id));
    expect(cs).toHaveLength(1);
    expect(cs[0].body).toContain("Когда привезёте?");
    await E.drainEngine();
    const notes = (await D().select().from(T().notifications)).filter((x) => /Вопрос клиента/.test(x.title));
    expect(new Set(notes.map((x) => x.userId))).toEqual(new Set([ownerId, managerId]));
    expect(notes[0].title).toContain(String(o.number));
  });
});

describe("/measure/<token>", () => {
  it("одинаковый 410 для чужого/просроченного/отозванного/выдуманного токена", async () => {
    const { o } = await mkOrder();
    const ok = await mkLink("measure", o.id);
    const foreign = await mkLink("order", o.id);
    const expired = await mkLink("measure", o.id, { expiresAt: new Date(Date.now() - 1000) });
    const revoked = await mkLink("measure", o.id);
    await mut.withTx((tx) => L.revokeLink(tx, revoked.id, SYS));
    const slot = M.slotValue(M.slotDays()[0].date, "day");
    const bodies = new Set<string>();
    for (const tk of [L.newLinkToken(), foreign.token, expired.token, revoked.token]) {
      const res = await mw.middleware(get(`/measure/${tk}`));
      expect(res.status).toBe(410);
      bodies.add(await res.text());
      const p = await measureSubmit.POST(form(`/measure/${tk}/submit`, { slot, address: "Рига, Бривибас 1-2" }), tctx(tk));
      expect(p.status).toBe(410);
      bodies.add(await p.text());
    }
    expect(bodies.size).toBe(1);
    expect((await mw.middleware(get(`/measure/${ok.token}`))).status).toBe(200);
    expect(await D().select().from(T().tasks)).toHaveLength(0);
  });

  it("слоты: 12 дней без воскресений, три окна; чужие значения отклоняются", () => {
    const days = M.slotDays();
    expect(days).toHaveLength(12);
    expect(days.every((d) => d.weekday !== "вс")).toBe(true);
    expect(M.parseSlots([M.slotValue(days[1].date, "morning"), M.slotValue(days[0].date, "evening")])).toEqual([M.slotValue(days[0].date, "evening"), M.slotValue(days[1].date, "morning")].sort());
    expect(() => M.parseSlots(["2020-01-01:day"])).toThrow(/из списка/);
    expect(() => M.parseSlots([`${days[0].date}:night`])).toThrow(/из списка/);
    expect(M.describeSlots([M.slotValue(days[0].date, "day")])).toContain("день 12:00–15:00");
  });

  it("страница: окна на 12 дней, форма без JS, имя первым словом, без данных клиента", async () => {
    const { o } = await mkOrder({ address: "Секретная улица 7-13" });
    const l = await mkLink("measure", o.id, { contactId: o.contactId });
    const html = await render(await measurePage.default({ params: Promise.resolve({ token: l.token }), searchParams: Promise.resolve({}) }));
    expect(html.match(/name="slot"/g)).toHaveLength(36);
    expect(html).toContain(`action="/measure/${l.token}/submit"`);
    expect(html).toContain('name="website"');
    expect(html).not.toMatch(/Секретная|anna\.secret|37129990000|<script/);
  });

  it("отправка: задача менеджеру с окнами и адресом, комментарий в заказе, адрес заказа заполнен, событие; повтор обновляет ту же задачу", async () => {
    const { o } = await mkOrder({ address: "" });
    const l = await mkLink("measure", o.id, { contactId: o.contactId });
    const days = M.slotDays();
    const res = await measureSubmit.POST(form(`/measure/${l.token}/submit`, { slot: [M.slotValue(days[0].date, "morning"), M.slotValue(days[2].date, "evening")], address: "Рига, Бривибас 1-2", comment: "Код 1234" }), tctx(l.token));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`/measure/${l.token}?sent=submit`);
    const tasks = await D().select().from(T().tasks);
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({ assigneeId: managerId, orderId: o.id, business: "homestory", contactId: o.contactId });
    expect(tasks[0].title).toMatch(/^Согласовать замер/);
    expect(tasks[0].description).toContain("Рига, Бривибас 1-2");
    expect(tasks[0].description).toContain("Код 1234");
    expect(tasks[0].description).toContain("утро 9:00–12:00");
    expect(tasks[0].description).toContain("вечер 15:00–18:00");
    const cs = await D().select().from(T().comments).where(eq(T().comments.entityId, o.id));
    expect(cs).toHaveLength(1);
    const [ord] = await D().select().from(T().orders).where(eq(T().orders.id, o.id));
    expect(ord.address).toBe("Рига, Бривибас 1-2");
    const ev = await events("measure.request_submitted");
    expect(ev).toHaveLength(1);
    expect(ev[0].payload).toMatchObject({ orderId: o.id, slots: 2 });
    expect((await events("link.submitted")).length).toBe(1);
    const notes = await D().select().from(T().notifications);
    expect(notes.some((x) => x.userId === managerId && /Согласовать замер/.test(x.title))).toBe(true);
    // повторная отправка той же ссылкой: ровно одна открытая задача, свежий текст
    await measureSubmit.POST(form(`/measure/${l.token}/submit`, { slot: M.slotValue(days[3].date, "day"), address: "Рига, Бривибас 5" }, "10.3.0.9"), tctx(l.token));
    const again = await D().select().from(T().tasks);
    expect(again).toHaveLength(1);
    expect(again[0].description).toContain("Бривибас 5");
    expect(again[0].description).not.toContain("утро 9:00");
    const [ord2] = await D().select().from(T().orders).where(eq(T().orders.id, o.id));
    expect(ord2.address).toBe("Рига, Бривибас 1-2"); // уже заполненный адрес заказа не затирается
  });

  it("без окна или без адреса — отказ, ничего не создаётся; honeypot — «успех» без записи; ссылка в базе не хранится", async () => {
    const { o } = await mkOrder();
    const l = await mkLink("measure", o.id, { contactId: o.contactId });
    const day = M.slotDays()[0].date;
    expect((await measureSubmit.POST(form(`/measure/${l.token}/submit`, { address: "Рига, Бривибас 1-2" }), tctx(l.token))).status).toBe(422);
    expect((await measureSubmit.POST(form(`/measure/${l.token}/submit`, { slot: M.slotValue(day, "day"), address: "ул" }), tctx(l.token))).status).toBe(400);
    expect((await measureSubmit.POST(form(`/measure/${l.token}/submit`, { slot: "2020-01-01:day", address: "Рига, Бривибас 1-2" }), tctx(l.token))).status).toBe(422);
    const bot = await measureSubmit.POST(form(`/measure/${l.token}/submit`, { slot: M.slotValue(day, "day"), address: "Рига, Бривибас 1-2", website: "x" }, "10.3.0.5"), tctx(l.token));
    expect(bot.status).toBe(303);
    expect(await D().select().from(T().tasks)).toHaveLength(0);
    await measureSubmit.POST(form(`/measure/${l.token}/submit`, { slot: M.slotValue(day, "day"), address: "Рига, Бривибас 1-2" }, "10.3.0.6"), tctx(l.token));
    const dump = JSON.stringify(await D().execute(sql`select t::text from domain_events t union all select t::text from audit_log t union all select t::text from tasks t union all select t::text from comments t union all select t::text from notifications t`));
    expect(dump).not.toContain(l.token);
  });
});

describe("выпуск и отзыв ссылок из карточки", () => {
  it("issueCardLink: новая ссылка отзывает прежнюю, cardLinks показывает просмотры и состояние без токена", async () => {
    const { o } = await mkOrder({ stage: "measure" });
    const a = await OL.issueCardLink("order", o.id, SYS);
    const b = await OL.issueCardLink("order", o.id, SYS);
    const m = await OL.issueCardLink("measure", o.id, SYS);
    expect((await mw.middleware(get(`/o/${a.token}`))).status).toBe(410);
    expect((await mw.middleware(get(`/o/${b.token}`))).status).toBe(200);
    expect((await mw.middleware(get(`/measure/${m.token}`))).status).toBe(200);
    await L.recordView({ id: b.id });
    const rows = await OL.cardLinks({ type: "order", id: o.id });
    expect(rows.filter((r) => r.purpose === "order").map((r) => r.state).sort()).toEqual(["live", "revoked"]);
    expect(rows.find((r) => r.id === b.id)!.views).toBe(1);
    expect(JSON.stringify(rows)).not.toContain(b.token);
    await OL.revokeCardLink(b.id, SYS);
    expect((await mw.middleware(get(`/o/${b.token}`))).status).toBe(410);
    const audit = await D().select().from(T().auditLog).where(eq(T().auditLog.entityType, "client_link"));
    expect(audit.map((x) => x.action)).toContain("link_created");
    expect(audit.map((x) => x.action)).toContain("status");
    const cancelled = await mkOrder({ stage: "cancelled" });
    await expect(OL.issueCardLink("order", cancelled.o.id, SYS)).rejects.toThrow(/отменён/);
  });
});
