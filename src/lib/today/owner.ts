/**
 * «Сегодня» владельца/менеджера (SPEC §3.1): одна загрузка данных на панель и на сводки.
 *
 * `ownerToday()` — единственный источник цифр. Страница `/` рисует `facts`, `digest()` (src/lib/digest) печатает те же `facts`:
 * цифры сводки не могут разойтись с цифрами панели (тест «сводка = панель»).
 */
import { and, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { addRigaDays } from "../time";
import { agenda, attention, bizRevenue, dayBounds } from "../overview";
import { debts, type DebtRow } from "../finance";
import { lapsedGuests } from "../crm/bookings";
import { listPasses, type PassView } from "../crm/passes";
import { debtReminderRefKey } from "../crm/rules";
import { decisionsFeed } from "../decisions/feed";
import { sumCents } from "../money";
import { t as tl } from "@/i18n";

export const WEEK_DAYS = 7;

/** Все числа, которые показывает панель и повторяет сводка. Деньги в центах, остальное — штуки. */
export type OwnerFacts = {
  "money.today": number;
  "money.yesterday": number;
  "money.week": number;
  /** Сколько из «7 дней» — визиты Altegio без платежа. */
  "money.altegio.week": number;
  "debt.cents": number;
  "debt.late": number;
  "debt.orders": number;
  "debt.remindable": number;
  unanswered: number;
  "unanswered.late": number;
  "tasks.overdue": number;
  "orders.stuck": number;
  "passes.ending": number;
  lapsed: number;
  "polar.visits.yesterday": number;
  "polar.noshow.yesterday": number;
  "polar.first.yesterday": number;
  "agenda.today": number;
  /** Только если передана сессия. */
  decisions?: number;
};
export type FactKey = keyof OwnerFacts;

export type TeamOverdue = { userId: string | null; name: string; n: number };
export type DecisionGroup = { kind: string; label: string; n: number };

export type OwnerToday = {
  at: Date;
  biz: Business[];
  facts: OwnerFacts;
  team: TeamOverdue[];
  debtRows: DebtRow[];
  endingPasses: PassView[];
  lapsedGuests: Awaited<ReturnType<typeof lapsedGuests>>;
  decisionGroups: DecisionGroup[];
};

const KIND_LABEL: Record<string, string> = {
  get outbox() { return tl("today.owner.otpravitVruchnuyu"); }, get review() { return tl("today.owner.proveritZadachu"); }, get mention() { return tl("today.owner.upominaniy"); }, get assignment() { return tl("today.owner.naznacheniy"); }, get approval() { return tl("today.owner.naUtverzhdenie"); }, get failure() { return tl("today.owner.sboev"); }, get info() { return tl("today.owner.soobscheniy"); },
};

/** Границы периодов «сегодня / вчера / 7 дней» по времени Риги. */
export function periods(now: Date) {
  const { from: todayFrom, to: todayTo } = dayBounds(now);
  const yFrom = addRigaDays(todayFrom, -1);
  const weekFrom = addRigaDays(todayFrom, -(WEEK_DAYS - 1));
  return { todayFrom, todayTo, yFrom, weekFrom, now };
}

export async function revenueCentsOf(biz: Business[], from: Date, to: Date): Promise<number> {
  return sumCents(await Promise.all(biz.map(async (b) => (await bizRevenue(b, from, to)).cents)));
}

/** Те же деньги, что и revenueCentsOf, плюс сколько из них — визиты Altegio без платежа (для подписи). */
export async function revenueSplitOf(biz: Business[], from: Date, to: Date): Promise<{ cents: number; altegioCents: number }> {
  const r = await Promise.all(biz.map((b) => bizRevenue(b, from, to)));
  return { cents: sumCents(r.map((x) => x.cents)), altegioCents: sumCents(r.map((x) => x.altegioCents)) };
}

export async function teamOverdue(biz: Business[], now = new Date()): Promise<TeamOverdue[]> {
  const t = schema.tasks;
  const rows = await db().select({ id: t.assigneeId, name: schema.users.name, n: sql<number>`count(*)::int` }).from(t)
    .leftJoin(schema.users, eq(schema.users.id, t.assigneeId))
    .where(and(eq(t.done, false), lt(t.dueAt, now), isNull(t.archivedAt), sql`(${t.business} is null or ${t.business} in ${biz})`))
    .groupBy(t.assigneeId, schema.users.name).orderBy(sql`count(*) desc`);
  return rows.map((r) => ({ userId: r.id, name: r.name ?? tl("today.owner.bezIspolnitelya"), n: r.n }));
}

/** Заказы с долгом, по которым сегодня ещё не создано напоминание («Напомнить N»). */
export async function remindableDebts(rows: DebtRow[], now: Date): Promise<DebtRow[]> {
  if (!rows.length) return [];
  const keys = rows.map((r) => debtReminderRefKey(r.orderId, now));
  const done = await db().select({ k: schema.tasks.refKey }).from(schema.tasks).where(inArray(schema.tasks.refKey, keys));
  const have = new Set(done.map((d) => d.k));
  return rows.filter((r, i) => !have.has(keys[i]));
}

export async function ownerToday(biz: Business[], now = new Date(), session?: Session | null): Promise<OwnerToday> {
  const p = periods(now);
  const polar = biz.includes("polar");
  const [today, yesterday, week, att, debtRows, team, passes, lapsed, ag, yv, feed] = await Promise.all([
    revenueCentsOf(biz, p.todayFrom, now), revenueCentsOf(biz, p.yFrom, p.todayFrom), revenueSplitOf(biz, p.weekFrom, now),
    attention(biz), biz.includes("homestory") ? debts(now) : Promise.resolve([] as DebtRow[]), teamOverdue(biz, now),
    polar ? listPasses({ limit: 300 }) : Promise.resolve([] as PassView[]),
    polar ? lapsedGuests(50) : Promise.resolve([]),
    agenda(biz, now),
    polar ? db().select({
      n: sql<number>`count(*) filter (where ${schema.bookings.status} = 'attended')::int`,
      no: sql<number>`count(*) filter (where ${schema.bookings.status} = 'no_show')::int`,
      first: sql<number>`count(*) filter (where ${schema.bookings.status} = 'attended' and ${schema.bookings.isFirstVisit})::int`,
    }).from(schema.bookings).where(and(sql`${schema.bookings.startsAt} >= ${p.yFrom.toISOString()}::timestamptz`, sql`${schema.bookings.startsAt} < ${p.todayFrom.toISOString()}::timestamptz`)) : Promise.resolve([{ n: 0, no: 0, first: 0 }]),
    session ? decisionsFeed(session, "mine", {}) : Promise.resolve(null),
  ]);
  const remind = await remindableDebts(debtRows, now);
  const ending = passes.filter((x) => x.status === "ending");
  const facts: OwnerFacts = {
    "money.today": today, "money.yesterday": yesterday, "money.week": week.cents, "money.altegio.week": week.altegioCents,
    "debt.cents": sumCents(debtRows.map((d) => d.debtCents)), "debt.late": sumCents(debtRows.filter((d) => d.late).map((d) => d.debtCents)),
    "debt.orders": debtRows.length, "debt.remindable": remind.length,
    unanswered: att.unanswered, "unanswered.late": att.slaBreached, "tasks.overdue": att.overdue, "orders.stuck": att.stuckOrders,
    "passes.ending": ending.length, lapsed: lapsed.length,
    "polar.visits.yesterday": yv[0].n, "polar.noshow.yesterday": yv[0].no, "polar.first.yesterday": yv[0].first,
    "agenda.today": ag.length,
    ...(feed ? { decisions: feed.length } : {}),
  };
  const groups = new Map<string, number>();
  for (const i of feed ?? []) groups.set(i.kind, (groups.get(i.kind) ?? 0) + 1);
  return {
    at: now, biz, facts, team, debtRows, endingPasses: ending, lapsedGuests: lapsed,
    decisionGroups: [...groups].map(([kind, n]) => ({ kind, label: KIND_LABEL[kind] ?? kind, n })).sort((a, b) => b.n - a.n),
  };
}
