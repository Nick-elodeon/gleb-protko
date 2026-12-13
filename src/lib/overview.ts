import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "./db";
import type { Business } from "./db/schema";
import { TZ, ymd } from "./time";
import { ORDER_STAGE_LABEL } from "./crm/constants";
import { toCents } from "./money";
import { dayAdd, systemTotals } from "./ads/repo";
import { newPeopleIdsBetween } from "./numbers/leads";
import { owed } from "./numbers/debt";
import { livePost } from "@/lib/content/live-posts";

const n = sql<number>`count(*)::int`;

export function dayBounds(d = new Date()) {
  const from = fromZonedTime(`${ymd(d)}T00:00:00`, TZ);
  // next local midnight (handles 23/25-hour DST days)
  const to = fromZonedTime(`${ymd(new Date(from.getTime() + 30 * 3600_000))}T00:00:00`, TZ);
  return { from, to };
}

export type AgendaItem = { at: Date; biz: Business; title: string; sub: string; href: string; kind: "visit" | "measure" | "pickup" | "delivery" | "task";
  /** Визит Polar уже начался, а статус так и остался «Записан»: нужно отметить «пришёл / не пришёл». */
  unmarked?: boolean };

/** Today's schedule across both businesses: Polar visits, HomeStory visits, tasks due. */
export async function agenda(biz: Business[], day = new Date()): Promise<AgendaItem[]> {
  const { from, to } = dayBounds(day);
  const items: AgendaItem[] = [];
  if (biz.includes("polar")) {
    const rows = await db().select({ b: schema.bookings, name: schema.contacts.name, cid: schema.contacts.id }).from(schema.bookings)
      .leftJoin(schema.contacts, eq(schema.contacts.id, schema.bookings.contactId))
      .where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, to), ne(schema.bookings.status, "cancelled")))
      .orderBy(asc(schema.bookings.startsAt));
    for (const r of rows) items.push({
      at: r.b.startsAt, biz: "polar", kind: "visit", title: r.name ?? "Клиент Altegio",
      sub: `${r.b.serviceTitle}${r.b.isFirstVisit ? ", первый визит" : ""}`, href: r.cid ? `/crm/contacts/${r.cid}` : "/bookings",
      unmarked: r.b.status === "booked" && r.b.startsAt < new Date(),
    });
  }
  if (biz.includes("homestory")) {
    const o = schema.orders;
    const rows = await db().select({ o, name: schema.contacts.name }).from(o).innerJoin(schema.contacts, eq(schema.contacts.id, o.contactId))
      .where(and(sql`${o.stage} not in ('done','cancelled')`, or(
        and(gte(o.measureAt, from), lt(o.measureAt, to)), and(gte(o.pickupAt, from), lt(o.pickupAt, to)), and(gte(o.deliveryAt, from), lt(o.deliveryAt, to)))));
    for (const r of rows) {
      const ev: [Date | null, AgendaItem["kind"], string][] = [[r.o.measureAt, "measure", "Замер"], [r.o.pickupAt, "pickup", "Забор штор"], [r.o.deliveryAt, "delivery", "Доставка и монтаж"]];
      for (const [at, kind, label] of ev) if (at && at >= from && at < to) items.push({
        at, biz: "homestory", kind, title: `${label}: ${r.name}`, sub: `№${r.o.number}, ${r.o.address}`, href: `/orders/${r.o.id}`,
      });
    }
  }
  const t = await db().select().from(schema.tasks)
    .where(and(eq(schema.tasks.done, false), gte(schema.tasks.dueAt, from), lt(schema.tasks.dueAt, to), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`));
  for (const x of t) items.push({ at: x.dueAt!, biz: x.business ?? biz[0], kind: "task", title: x.title, sub: "Задача", href: "/tasks" });
  return items.sort((a, b) => a.at.getTime() - b.at.getTime());
}

async function newPeopleCount(biz: Business[], from: Date, to: Date): Promise<{ n: number }[]> {
  const rows = (await db().execute(sql`select count(*)::int as n from ${newPeopleIdsBetween(biz, from, to)} ids(id)`)) as unknown as { n: number }[];
  return [{ n: rows[0]?.n ?? 0 }];
}

export async function attention(biz: Business[]) {
  const now = new Date();
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const [[unanswered], [slaBreached], [overdue], [approvals], [newLeads], [stuckOrders]] = await Promise.all([
    db().select({ n }).from(schema.conversations).where(and(inArray(schema.conversations.business, biz), eq(schema.conversations.status, "open"), gt(schema.conversations.unread, 0))),
    db().select({ n }).from(schema.conversations).where(and(inArray(schema.conversations.business, biz), eq(schema.conversations.status, "open"), gt(schema.conversations.unread, 0), isNotNull(schema.conversations.slaDueAt), lt(schema.conversations.slaDueAt, now))),
    db().select({ n }).from(schema.tasks).where(and(eq(schema.tasks.done, false), lt(schema.tasks.dueAt, now), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`)),
    db().select({ n }).from(schema.posts).where(and(inArray(schema.posts.status, ["pending_approval", "ready"]), inArray(schema.posts.business, biz), livePost())),
    // «Новые заявки» = new PEOPLE (contact or first deal, any channel), the one definition of `lib/numbers/leads.ts`; a count of deals gave 0 for a contact without a deal
    newPeopleCount(biz, since, now),
    biz.includes("homestory")
      ? db().select({ n }).from(schema.orders).where(and(sql`${schema.orders.stage} not in ('done','cancelled','new')`, lt(schema.orders.stageChangedAt, new Date(now.getTime() - 7 * 86_400_000))))
      : Promise.resolve([{ n: 0 }]),
  ]);
  const debt = await receivables(biz);
  return { unanswered: unanswered.n, slaBreached: slaBreached.n, overdue: overdue.n, approvals: approvals.n, newLeads: newLeads.n, stuckOrders: stuckOrders.n, debtCents: debt.cents, debtOrders: debt.orders, debtLateCents: debt.lateCents };
}

/**
 * Долги клиентов: одна функция `owed()` из `lib/numbers/debt.ts` (заказы HomeStory и счета без заказа, каждый евро один раз). `lateCents` — заказ готов
 * или срок счёта прошёл, а денег нет; `orders` — число строк долга (заказов и счетов). Метрика `money.debt`, «Сегодня», /finance и отчёт читают то же число.
 */
export async function receivables(biz: Business[] = ["polar", "homestory"], today = ymd(new Date())) {
  const o = await owed(biz, today);
  return { cents: o.value ?? 0, lateCents: o.lateCents, orders: o.items.length };
}

export type OverdueItem = { id: string; title: string; dueAt: Date; biz: Business | null; href: string };

/** Просроченные задачи (срок прошёл, не выполнены): показываются на обзоре сразу, без прокрутки. */
export async function overdueTasks(biz: Business[], limit = 5): Promise<{ items: OverdueItem[]; total: number }> {
  const t = schema.tasks;
  const cond = and(eq(t.done, false), lt(t.dueAt, new Date()), sql`(${t.business} is null or ${t.business} in ${biz})`);
  const [rows, [c]] = await Promise.all([
    db().select().from(t).where(cond).orderBy(asc(t.dueAt)).limit(limit),
    db().select({ n }).from(t).where(cond),
  ]);
  return { items: rows.map((x) => ({ id: x.id, title: x.title, dueAt: x.dueAt!, biz: x.business, href: x.orderId ? `/orders/${x.orderId}` : x.contactId ? `/crm/contacts/${x.contactId}` : "/tasks?view=overdue" })), total: c.n };
}

/**
 * Выручка бизнеса за период (центы) и визиты Polar. Единственное место, где считается «получено»:
 * KPI за 30 дней, «Деньги сегодня» и сводки берут цифры отсюда (SPEC §3.1: цифры сводки = цифры панели).
 * Выручка = деньги по журналу платежей (кассовый метод, по дате платежа, без отменённых; возвраты вычитаются).
 * Polar дополнительно: посещённые записи Altegio, по которым нет ни одного платежа — отдельным полем `altegioCents` (оценка по прайсу), в `cents` они НЕ входят.
 */
export async function bizRevenue(b: Business, from: Date, to: Date): Promise<{ cents: number; paymentsCents: number; altegioCents: number; visits?: number; firstVisits?: number }> {
  const p = schema.payments;
  const [pay] = await db().select({ s: sql<string>`coalesce(sum(${p.amount}), 0)::text` }).from(p)
    .where(and(eq(p.business, b), gte(p.paidAt, from), lt(p.paidAt, to), sql`${p.voidedAt} is null`));
  const payCents = toCents(pay.s);
  if (b !== "polar") return { cents: payCents, paymentsCents: payCents, altegioCents: 0 };
  const bk = schema.bookings;
  const [v] = await db().select({
    n, first: sql<number>`count(*) filter (where ${bk.isFirstVisit})::int`,
    // Altegio-записи без платежа: сумма из Altegio; записи с платежом уже учтены в payCents
    sum: sql<string>`coalesce(sum(${bk.amount}) filter (where ${bk.origin} = 'altegio' and not exists (select 1 from payments pp where pp.booking_id = bookings.id and pp.voided_at is null)), 0)::text`,
  }).from(bk).where(and(gte(bk.startsAt, from), lt(bk.startsAt, to), eq(bk.status, "attended")));
  const altegioCents = toCents(v.sum);
  // `cents` = money that CAME (the payment journal): the same figure as «Получено». The Altegio estimate is `altegioCents`, shown apart, never added.
  return { cents: payCents, paymentsCents: payCents, altegioCents, visits: v.n, firstVisits: v.first };
}

/**
 * Owner KPIs for a period, per business. Значения отдаются в евро (число), внутри считаются в центах (`bizRevenue`).
 */
export async function kpis(biz: Business[], from: Date, to: Date) {
  const out: Record<Business, { revenue: number; leads: number; won: number; visits?: number; firstVisits?: number; ordersInWork?: number; spend: number; adLeads: number; /** Polar: визиты Altegio без внесённой оплаты, оценка по прайсу, евро (не входит в `revenue`). */ unpaidVisits?: number }> = {
    polar: { revenue: 0, leads: 0, won: 0, spend: 0, adLeads: 0 }, homestory: { revenue: 0, leads: 0, won: 0, spend: 0, adLeads: 0 },
  };
  const fromDay = ymd(from), toDay = ymd(to);
  for (const b of biz) {
    const [[leads], [won], ads, adsMeta, rev] = await Promise.all([
      db().select({ n }).from(schema.deals).where(and(eq(schema.deals.business, b), gte(schema.deals.createdAt, from), lt(schema.deals.createdAt, to))),
      db().select({ n }).from(schema.deals).where(and(eq(schema.deals.business, b), eq(schema.deals.status, "won"), gte(schema.deals.closedAt, from), lt(schema.deals.closedAt, to))),
      // реклама: единая точка чтения (`ads/repo`); период [fromDay, toDay), в repo границы включительные
      systemTotals(fromDay, dayAdd(toDay, -1), b),
      systemTotals(fromDay, dayAdd(toDay, -1), b, "meta"), // B1: «заявки из рекламы» = результаты Meta; конверсии Google не складываются с ними
      bizRevenue(b, from, to),
    ]);
    out[b].leads = leads.n; out[b].won = won.n; out[b].spend = ads.spendCents / 100; out[b].adLeads = adsMeta.leads;
    out[b].revenue = rev.paymentsCents / 100; // «получено»: платёжный журнал; визиты Altegio без оплаты — отдельно (`unpaidVisits`), не выручка
    if (b === "polar") { out.polar.visits = rev.visits; out.polar.firstVisits = rev.firstVisits; out.polar.unpaidVisits = rev.altegioCents / 100; }
    else {
      const [inWork] = await db().select({ n }).from(schema.orders).where(sql`${schema.orders.stage} not in ('done','cancelled')`);
      out.homestory.ordersInWork = inWork.n;
    }
  }
  return out;
}

/** Polar clients who came at least twice and have not been back for 30+ days. */
export async function atRisk(limit = 6) {
  return db().select().from(schema.contacts)
    .where(and(sql`${schema.contacts.businesses} @> '["polar"]'::jsonb`, gte(schema.contacts.visits, 2), lt(schema.contacts.lastVisitAt, new Date(Date.now() - 30 * 86_400_000))))
    .orderBy(desc(schema.contacts.visits)).limit(limit);
}

export async function openOrdersByStage() {
  const rows = await db().select({ stage: schema.orders.stage, n }).from(schema.orders).where(sql`${schema.orders.stage} not in ('done','cancelled')`).groupBy(schema.orders.stage);
  return rows.map((r) => ({ label: ORDER_STAGE_LABEL[r.stage], n: r.n, stage: r.stage }));
}

export async function latestConversations(biz: Business[], limit = 5) {
  return db().select({ c: schema.conversations, name: schema.contacts.name }).from(schema.conversations)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.conversations.contactId))
    .where(and(inArray(schema.conversations.business, biz), eq(schema.conversations.status, "open"), gt(schema.conversations.unread, 0)))
    .orderBy(asc(schema.conversations.slaDueAt), desc(schema.conversations.lastMessageAt)).limit(limit);
}

/**
 * Блок целей «Сегодня» (3C): светофоры считает `src/lib/metrics` (`metricPeriod` — та же функция, что у baseline лаборатории
 * и у цифр целей). Деньги за день и период берутся оттуда же из `bizRevenue` (выше), второй формулы нет.
 */
export { goalLights, GOAL_SLOTS, type GoalLight } from "./metrics/goals";

export { lte };
