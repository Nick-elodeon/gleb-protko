/**
 * Аудит w6, HomeStory: сделка следует за заказом (замер → КП → оплата → закрыт), воронки Bitrix не двигаются,
 * «Что дальше» не говорит «срочных дел нет» при просроченной задаче, поиск находит по второй части имени,
 * этап заказа «отстаёт» — предложение, а не молчание.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { eq } from "drizzle-orm";
import { useTestEnv, resetDb } from "./setup-db";

useTestEnv();
vi.mock("@/lib/queue", () => ({ Q: {}, enqueue: vi.fn(async () => "job"), boss: vi.fn(), stopBoss: vi.fn() }));

import { dealTargetFromOrders, orderKindForPipeline, type DealOrderFacts } from "@/lib/orders/deal-sync";
import { orderStageBehind, liveQuoteOf } from "@/lib/orders/next-step";
import { foldTerm } from "@/lib/crm/search";
import { contactNextStep } from "@/components/crm/contact-next-step";
import { fieldLabel, fmtValue, impersonalSummary } from "@/lib/activity/format";

const f = (o: Partial<DealOrderFacts> = {}): DealOrderFacts => ({ kind: "sewing", stage: "new", measured: false, measureAt: null, pickupAt: null, quote: "none", paidCents: 0, ...o });

describe("правило «сделка следует за заказом» (чистая функция)", () => {
  it("пошив: дата замера → «Замер назначен», размеры → «Замер выполнен», КП отправлено → «КП отправлено», деньги → «Предоплата»", () => {
    expect(dealTargetFromOrders("hs_sewing", [f()]).stageKey).toBeNull();
    expect(dealTargetFromOrders("hs_sewing", [f({ measureAt: new Date() })]).stageKey).toBe("measure_set");
    expect(dealTargetFromOrders("hs_sewing", [f({ measured: true })]).stageKey).toBe("measure_set");
    expect(dealTargetFromOrders("hs_sewing", [f({ quote: "draft" })]).stageKey).toBe("measure_set");
    expect(dealTargetFromOrders("hs_sewing", [f({ quote: "sent" })]).stageKey).toBe("quote");
    expect(dealTargetFromOrders("hs_sewing", [f({ quote: "accepted", paidCents: 60000 })]).stageKey).toBe("prepaid");
    expect(dealTargetFromOrders("hs_sewing", [f({ stage: "in_work" })]).stageKey).toBe("production");
    expect(dealTargetFromOrders("hs_sewing", [f({ stage: "delivery" })]).stageKey).toBe("montage");
  });
  it("химчистка: КП → «Оценка отправлена», забор → «Забор назначен»; заказ другого вида этап не двигает", () => {
    expect(dealTargetFromOrders("hs_cleaning", [f({ kind: "cleaning", quote: "sent" })]).stageKey).toBe("estimate");
    expect(dealTargetFromOrders("hs_cleaning", [f({ kind: "cleaning", pickupAt: new Date() })]).stageKey).toBe("pickup_set");
    expect(dealTargetFromOrders("hs_sewing", [f({ kind: "cleaning", pickupAt: new Date(), paidCents: 100 })]).stageKey).toBeNull();
  });
  it("выиграна, только когда все неотменённые заказы закрыты; отменённый не считается", () => {
    expect(dealTargetFromOrders("hs_sewing", [f({ stage: "done" })]).won).toBe(true);
    expect(dealTargetFromOrders("hs_sewing", [f({ stage: "done" }), f({ stage: "quote" })]).won).toBe(false);
    expect(dealTargetFromOrders("hs_sewing", [f({ stage: "done" }), f({ stage: "cancelled" })]).won).toBe(true);
    expect(dealTargetFromOrders("hs_sewing", [f({ stage: "cancelled", paidCents: 500 })])).toMatchObject({ stageKey: null, won: false });
  });
  it("воронка из Bitrix не двигается", () => {
    expect(dealTargetFromOrders("bx0", [f({ stage: "done", paidCents: 1 })])).toMatchObject({ stageKey: null, won: false });
  });
  it("вид заказа по воронке сделки", () => {
    expect(orderKindForPipeline({ key: "hs_sewing" })).toBe("sewing");
    expect(orderKindForPipeline({ key: "hs_cleaning" })).toBe("cleaning");
    expect(orderKindForPipeline({ key: "bx0", label: "Шторы на заказ" })).toBe("sewing");
    expect(orderKindForPipeline({ key: "bx2", label: "Химчистка штор" })).toBe("cleaning");
    expect(orderKindForPipeline({ key: "leads", label: "Заявки" })).toBeNull();
  });
});

describe("этап заказа отстаёт от фактов", () => {
  const base = { kind: "sewing" as const, stage: "new" as const, measured: true, totalCents: 0, paidCents: 0, prepaidCents: 0, fabricStatus: null, now: new Date() };
  it("КП отправлено, заказ на «Новый» → предложить «КП»; принято и оплачено → «Предоплата»", () => {
    expect(orderStageBehind({ ...base, quote: null })).toBeNull();
    expect(orderStageBehind({ ...base, quote: { status: "sent", sentAt: new Date() } })).toBe("quote");
    expect(orderStageBehind({ ...base, stage: "quote", quote: { status: "accepted", sentAt: new Date() }, totalCents: 120000, paidCents: 60000 })).toBe("prepaid");
    expect(orderStageBehind({ ...base, stage: "in_work", quote: { status: "accepted", sentAt: new Date() }, paidCents: 60000 })).toBeNull();
    expect(orderStageBehind({ ...base, kind: "cleaning", pickupAt: new Date(), quote: null })).toBe("pickup");
  });
  it("действующее КП: принятое, иначе отправленное, иначе последнее", () => {
    expect(liveQuoteOf([{ status: "draft", n: 2 }, { status: "sent", n: 1 }])?.status).toBe("sent");
    expect(liveQuoteOf([{ status: "draft" }])?.status).toBe("draft");
    expect(liveQuoteOf([])).toBeNull();
  });
});

describe("мелкие правила", () => {
  it("поиск: «й» не теряется («Тестовый» ищет «тестовый», а не «тестовыи»)", () => {
    expect(foldTerm("Тестовый")).toBe("тестовый");
    expect(foldTerm("Bērziņa")).toBe("berzina");
    expect(foldTerm("Ёлка")).toBe("елка");
  });
  it("«Что дальше» клиента: просроченная задача важнее «Срочных дел нет»", () => {
    const now = new Date();
    const s = contactNextStep({ debtCents: 0, polar: false, attended: [], nextBookingAt: null, now, overdueTask: { title: "Перезвонить Ирине", dueAt: new Date(now.getTime() - 86_400_000) } });
    expect(s.key).toBe("overdue_task");
    expect(s.situation).toContain("Перезвонить Ирине");
    expect(contactNextStep({ debtCents: 0, polar: false, attended: [], nextBookingAt: null, now }).key).toBe("none");
  });
  it("лента: «Откуда узнали» вместо how_found, без «Система изменил(а)»", () => {
    expect(fieldLabel("how_found", {})).toBe("Откуда узнали");
    expect(fmtValue("facebook", undefined, "how_found")).not.toBe("facebook");
    expect(fieldLabel("someInternalKey", {})).toBe("Поле");
    const consent = impersonalSummary("update", "Клиент", [{ field: "consent.marketing_whatsapp", label: "Согласие: Рассылки: WhatsApp", from: "—", to: "Дано" }]);
    expect(consent).toBe("Согласие дано: Рассылки: WhatsApp");
    expect(consent).not.toContain("(а)");
  });
});

describe("сделка следует за заказом (база)", () => {
  let dbm: typeof import("@/lib/db");
  let svc: typeof import("@/lib/crm/service");
  let sync: typeof import("@/lib/orders/deal-sync");
  let pay: typeof import("@/lib/crm/payments");
  let quote: typeof import("@/lib/quote");
  let orders: typeof import("@/lib/orders");
  const D = () => dbm.db();
  const S = () => dbm.schema;
  const stageOf = async (id: string) => (await D().select().from(S().deals).where(eq(S().deals.id, id)))[0];

  beforeAll(async () => {
    dbm = await import("@/lib/db");
    await resetDb();
    svc = await import("@/lib/crm/service");
    sync = await import("@/lib/orders/deal-sync");
    pay = await import("@/lib/crm/payments");
    quote = await import("@/lib/quote");
    orders = await import("@/lib/orders");
  });
  afterAll(async () => { await dbm.closeDb(); });

  it("замер → КП → предоплата → закрыт: этапы сделки идут сами, сделка выиграна на последнем этапе", async () => {
    const [c] = await D().insert(S().contacts).values({ name: "Клиент Синхрон", phone: "+37120001111", businesses: ["homestory"] }).returning();
    const deal = await svc.createDeal({ business: "homestory", contactId: c.id, title: "Шторы", stage: "hs_sewing:lead" });
    const o = await svc.createOrder({ kind: "sewing", contactId: c.id, dealId: deal.id, address: "Rīga", measureAt: new Date(Date.now() + 86_400_000), stage: "measure", actor: "Глеб" });
    expect((await stageOf(deal.id)).stage).toBe("hs_sewing:measure_set");
    await orders.updateOrderFields(o.id, { items: [{ room: "Гостиная", windows: 1, kind: "Портьеры", widthCm: 300, heightCm: 260 }] }, "Глеб");
    expect((await stageOf(deal.id)).stage).toBe("hs_sewing:measure_set");
    const q = await quote.createQuote(o.id, { name: "Глеб" });
    await quote.updateDraft(q.id, { lines: [{ title: "Портьеры", qty: 1, unit: "шт", price: 1200 }], discountPercent: 0, discountLabel: "", prepayPercent: 50, terms: "", language: "ru", validUntil: null });
    await quote.sendQuote(q.id, { name: "Глеб" });
    expect((await stageOf(deal.id)).stage).toBe("hs_sewing:quote");
    await quote.acceptQuote(q.id, { name: "Глеб" });
    await pay.recordPayment({ orderId: o.id, amountCents: 60000, kind: "prepay", clientKey: "sync-test-1", actor: { name: "Глеб" } });
    expect((await stageOf(deal.id)).stage).toBe("hs_sewing:prepaid");
    expect((await stageOf(deal.id)).status).toBe("open");
    for (const st of ["prepaid", "in_work", "ready", "delivery", "done"] as const) await svc.moveOrder(o.id, st, { actor: "Глеб" });
    const won = await stageOf(deal.id);
    expect(won.status).toBe("won");
    expect(won.stage).toBe("hs_sewing:montage");
    const acts = await D().select().from(S().activities).where(eq(S().activities.ref, `deal:${deal.id}`));
    expect(acts.some((a) => a.text.includes(`по заказу №${o.number}`))).toBe(true);
  });

  it("одна лента: история сделки (этапы по заказу) видна в «Активности» сделки", async () => {
    const [d] = await D().select().from(S().deals).where(eq(S().deals.title, "Шторы"));
    const owner = { userId: "00000000-0000-4000-8000-0000000000aa", role: "owner", name: "Глеб", job: "owner", businesses: ["homestory", "polar"], flags: { finance: true, health: false, export: false, approve: true }, approveLimitCents: null, features: {} } as never;
    const feed = await import("@/lib/activity/feed");
    const page = await feed.activityFeed(owner, { type: "deal", id: d.id });
    const notes = page.items.filter((i) => i.kind === "change" && i.action === "note").map((i) => (i as { summary: string }).summary);
    expect(notes.some((t) => t.includes("Смета отправлена") && t.includes("по заказу"))).toBe(true);
    expect(page.has.changes).toBe(true);
  });

  it("назад не двигает; отмена заказа сделку не трогает", async () => {
    const [c] = await D().insert(S().contacts).values({ name: "Клиент Назад", businesses: ["homestory"] }).returning();
    const deal = await svc.createDeal({ business: "homestory", contactId: c.id, title: "Шторы 2", stage: "hs_sewing:quote" });
    const o = await svc.createOrder({ kind: "sewing", contactId: c.id, dealId: deal.id, address: "Rīga", measureAt: new Date(), stage: "measure" });
    expect((await stageOf(deal.id)).stage).toBe("hs_sewing:quote");
    await svc.moveOrder(o.id, "cancelled");
    expect(await stageOf(deal.id)).toMatchObject({ stage: "hs_sewing:quote", status: "open" });
  });

  it("сделка воронки Bitrix: этап и статус не трогаются", async () => {
    const [p] = await D().insert(S().pipelines).values({ business: "homestory", key: "bxsync", name: "Шторы на заказ", source: "bitrix" } as never).returning();
    await D().insert(S().pipelineStages).values({ pipelineId: p.id, key: "NEW", name: "Новая", semantics: "process", sort: 1 } as never);
    const [c] = await D().insert(S().contacts).values({ name: "Клиент Bitrix", businesses: ["homestory"] }).returning();
    const deal = await svc.createDeal({ business: "homestory", contactId: c.id, title: "Из Bitrix", stage: "bxsync:NEW" });
    const o = await svc.createOrder({ kind: "sewing", contactId: c.id, dealId: deal.id, address: "Rīga", stage: "new" });
    for (const st of ["measure", "quote", "prepaid", "in_work", "ready", "delivery", "done"] as const) await svc.moveOrder(o.id, st);
    expect(await sync.syncDealWithOrder(o.id)).toBeNull();
    expect(await stageOf(deal.id)).toMatchObject({ stage: "bxsync:NEW", status: "open" });
  });
});
