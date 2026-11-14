import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "./db";
import type { Business } from "./db/schema";
import { TZ, ymd } from "./time";
import { ORDER_STAGE_LABEL } from "./crm/constants";

const n = sql<number>`count(*)::int`;

export function dayBounds(d = new Date()) {
  const from = fromZonedTime(`${ymd(d)}T00:00:00`, TZ);
  // next local midnight (handles 23/25-hour DST days)
  const to = fromZonedTime(`${ymd(new Date(from.getTime() + 30 * 3600_000))}T00:00:00`, TZ);
  return { from, to };
}

export type AgendaItem = { at: Date; biz: Business; title: string; sub: string; href: string; kind: "visit" | "measure" | "pickup" | "delivery" | "task" };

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

export async function attention(biz: Business[]) {
  const now = new Date();
  const since = new Date(now.getTime() - 7 * 86_400_000);
  const [[unanswered], [slaBreached], [overdue], [approvals], [newLeads], [stuckOrders]] = await Promise.all([
    db().select({ n }).from(schema.conversations).where(and(inArray(schema.conversations.business, biz), eq(schema.conversations.status, "open"), gt(schema.conversations.unread, 0))),
    db().select({ n }).from(schema.conversations).where(and(inArray(schema.conversations.business, biz), eq(schema.conversations.status, "open"), isNotNull(schema.conversations.slaDueAt), lt(schema.conversations.slaDueAt, now))),
    db().select({ n }).from(schema.tasks).where(and(eq(schema.tasks.done, false), lt(schema.tasks.dueAt, now), sql`(${schema.tasks.business} is null or ${schema.tasks.business} in ${biz})`)),
    db().select({ n }).from(schema.posts).where(and(inArray(schema.posts.status, ["pending_approval", "ready"]), inArray(schema.posts.business, biz))),
    db().select({ n }).from(schema.deals).where(and(inArray(schema.deals.business, biz), gte(schema.deals.createdAt, since))),
    biz.includes("homestory")
      ? db().select({ n }).from(schema.orders).where(and(sql`${schema.orders.stage} not in ('done','cancelled','new')`, lt(schema.orders.stageChangedAt, new Date(now.getTime() - 7 * 86_400_000))))
      : Promise.resolve([{ n: 0 }]),
  ]);
  return { unanswered: unanswered.n, slaBreached: slaBreached.n, overdue: overdue.n, approvals: approvals.n, newLeads: newLeads.n, stuckOrders: stuckOrders.n };
}

/** Owner KPIs for a period, per business. */
export async function kpis(biz: Business[], from: Date, to: Date) {
  const out: Record<Business, { revenue: number; leads: number; won: number; visits?: number; firstVisits?: number; ordersInWork?: number; spend: number; adLeads: number }> = {
    polar: { revenue: 0, leads: 0, won: 0, spend: 0, adLeads: 0 }, homestory: { revenue: 0, leads: 0, won: 0, spend: 0, adLeads: 0 },
  };
  const fromDay = ymd(from), toDay = ymd(to);
  for (const b of biz) {
    const [[leads], [won], [ads]] = await Promise.all([
      db().select({ n }).from(schema.deals).where(and(eq(schema.deals.business, b), gte(schema.deals.createdAt, from), lt(schema.deals.createdAt, to))),
      db().select({ n, v: sql<number>`coalesce(sum(${schema.deals.value}),0)::float` }).from(schema.deals).where(and(eq(schema.deals.business, b), eq(schema.deals.status, "won"), gte(schema.deals.closedAt, from), lt(schema.deals.closedAt, to))),
      db().select({ s: sql<number>`coalesce(sum(${schema.adInsightsDaily.spend}),0)::float`, l: sql<number>`coalesce(sum(${schema.adInsightsDaily.leads}),0)::int` }).from(schema.adInsightsDaily)
        .where(and(eq(schema.adInsightsDaily.business, b), gte(schema.adInsightsDaily.day, fromDay), lt(schema.adInsightsDaily.day, toDay))),
    ]);
    out[b].leads = leads.n; out[b].won = won.n; out[b].spend = ads.s; out[b].adLeads = ads.l;
    if (b === "polar") {
      const [v] = await db().select({ n, first: sql<number>`count(*) filter (where ${schema.bookings.isFirstVisit})::int`, sum: sql<number>`coalesce(sum(${schema.bookings.amount}),0)::float` })
        .from(schema.bookings).where(and(gte(schema.bookings.startsAt, from), lt(schema.bookings.startsAt, to), eq(schema.bookings.status, "attended")));
      out.polar.visits = v.n; out.polar.firstVisits = v.first; out.polar.revenue = v.sum + won.v;
    } else {
      const [[paid], [inWork]] = await Promise.all([
        db().select({ s: sql<number>`coalesce(sum(${schema.orders.paid}),0)::float` }).from(schema.orders).where(and(gte(schema.orders.stageChangedAt, from), lt(schema.orders.stageChangedAt, to), eq(schema.orders.stage, "done"))),
        db().select({ n }).from(schema.orders).where(sql`${schema.orders.stage} not in ('done','cancelled')`),
      ]);
      out.homestory.revenue = paid.s; out.homestory.ordersInWork = inWork.n;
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

export { lte };
