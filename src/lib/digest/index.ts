/**
 * `digest(kind, opts)` — детерминированный факт-лист сводок (SPEC §3.1, 2C): утро (daily), вечер (evening), неделя (weekly).
 * ИИ-текста нет. ≤10 строк. Цифры берутся из тех же функций, что рисуют панель «Сегодня» (`ownerToday`): `facts[key]` совпадает
 * с `ownerToday().facts[key]` побайтно (тест `tests/digest.test.ts`).
 */
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { Session } from "../auth";
import { fmtMoney } from "../money";
import { addRigaDays, ymd } from "../time";
import { ownerToday, periods, revenueCentsOf, type FactKey, type OwnerToday } from "../today/owner";
import { dayBounds, kpis } from "../overview";
import { debts } from "../finance";
import { dayRange } from "../crm/bookings";
import { closeRefKey } from "../today/close-day";

export type DigestKind = "daily" | "evening" | "weekly";
export type DigestLine = { key: string; text: string; href?: string };
export type Digest = {
  kind: DigestKind;
  title: string;
  at: Date;
  biz: Business[];
  lines: DigestLine[];
  /** Все числа, на которых построены строки. Деньги в центах. */
  facts: Record<string, number>;
  actions: { label: string; href: string }[];
  /** Простой текст: строки через перевод строки. */
  text: string;
};

export const DIGEST_MAX_LINES = 10;
const eur = (c: number) => fmtMoney(c, { decimals: "auto" });
const signed = (c: number) => `${c >= 0 ? "+" : "−"}${eur(Math.abs(c))}`;
export const plural = (n: number, one: string, few: string, many: string) => {
  const a = Math.abs(n), m10 = a % 10, m100 = a % 100;
  return m10 === 1 && m100 !== 11 ? one : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many;
};
const MONTHS = ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"];
const dateLabel = (d: Date) => { const [, m, day] = ymd(d).split("-").map(Number); return `${day} ${MONTHS[m - 1]}`; };

type Ctx = { biz: Business[]; now: Date; session?: Session | null };
const F = (t: OwnerToday, k: FactKey) => (t.facts[k] ?? 0) as number;

/** Утро: что горит и сколько денег. Те же числа, что на панели. */
async function daily(c: Ctx, t: OwnerToday): Promise<{ lines: DigestLine[]; actions: Digest["actions"] }> {
  const L: DigestLine[] = [];
  const polar = c.biz.includes("polar"), hs = c.biz.includes("homestory");
  if (c.session && t.facts.decisions !== undefined) {
    const n = t.facts.decisions;
    L.push({ key: "decisions", href: "/decisions", text: n ? `Ждут вас: ${n} в «Решениях»` : "Решений нет ✓" });
  }
  if (polar) {
    const v = F(t, "polar.visits.yesterday"), no = F(t, "polar.noshow.yesterday");
    L.push({ key: "polar.yesterday", href: "/bookings", text: `Вчера Polar: ${v} ${plural(v, "визит", "визита", "визитов")}${no ? `, ${no} ${plural(no, "неявка", "неявки", "неявок")}` : ""}` });
  }
  L.push({ key: "money", href: "/finance", text: `Деньги: сегодня ${signed(F(t, "money.today"))} · вчера ${signed(F(t, "money.yesterday"))} · 7 дней ${signed(F(t, "money.week"))}${F(t, "money.altegio.week") > 0 ? ` (из них ${signed(F(t, "money.altegio.week"))} — визиты Polar в Altegio, где оплата ещё не отмечена)` : ""}` });
  if (hs) L.push({ key: "debt", href: "/finance#debts", text: F(t, "debt.orders") ? `Должны: ${eur(F(t, "debt.cents"))}, просрочено ${eur(F(t, "debt.late"))} (${F(t, "debt.orders")} ${plural(F(t, "debt.orders"), "заказ", "заказа", "заказов")})` : "Долгов нет" });
  const un = F(t, "unanswered");
  L.push({ key: "unanswered", href: "/inbox", text: un ? `${un} ${plural(un, "клиент ждёт", "клиента ждут", "клиентов ждут")} ответа${F(t, "unanswered.late") ? `, из них ${F(t, "unanswered.late")} — дольше 15 минут` : ""}` : "Все клиенты получили ответ" });
  const od = F(t, "tasks.overdue");
  if (od) L.push({ key: "overdue", href: "/tasks?view=overdue", text: `${od} ${plural(od, "задача команды просрочена", "задачи команды просрочены", "задач команды просрочены")}${t.team.length ? ` (${t.team.slice(0, 3).map((x) => `${x.name === "Без исполнителя" ? "без исполнителя" : x.name.split(" ")[0]}: ${x.n}`).join(" · ")})` : ""}` });
  if (hs && F(t, "orders.stuck")) L.push({ key: "stuck", href: "/orders", text: `Заказов застряло: ${F(t, "orders.stuck")}` });
  if (polar && F(t, "passes.ending")) L.push({ key: "passes", href: "/bookings/passes", text: `Абонементы на грани: ${F(t, "passes.ending")}` });
  L.push({ key: "agenda", href: "/", text: `Сегодня в расписании: ${F(t, "agenda.today")}` });
  return { lines: L, actions: [{ label: "Открыть панель", href: "/" }, ...(F(t, "debt.remindable") ? [{ label: `Напомнить о долге (${F(t, "debt.remindable")})`, href: "/?remind=debts" }] : [])] };
}

/** Вечер: итог дня и закрыт ли он. */
async function evening(c: Ctx, t: OwnerToday): Promise<{ lines: DigestLine[]; facts: Record<string, number>; actions: Digest["actions"] }> {
  const { from, to } = dayBounds(c.now);
  const L: DigestLine[] = [], facts: Record<string, number> = {};
  const polar = c.biz.includes("polar");
  if (polar) {
    const b = schema.bookings;
    const [r] = await db().select({
      v: sql<number>`count(*) filter (where ${b.status} = 'attended')::int`, no: sql<number>`count(*) filter (where ${b.status} = 'no_show')::int`,
      open: sql<number>`count(*) filter (where ${b.status} = 'booked' and ${b.startsAt} < ${c.now.toISOString()}::timestamptz)::int`,
    }).from(b).where(and(gte(b.startsAt, from), lt(b.startsAt, to)));
    facts["polar.visits.today"] = r.v; facts["polar.noshow.today"] = r.no; facts["polar.unmarked.today"] = r.open;
    L.push({ key: "polar.today", href: "/bookings", text: `Polar сегодня: ${r.v} ${plural(r.v, "визит", "визита", "визитов")}${r.no ? `, ${r.no} ${plural(r.no, "неявка", "неявки", "неявок")}` : ""}${r.open ? `, без отметки: ${r.open}` : ""}` });
  }
  L.push({ key: "money", href: "/finance", text: `Получено сегодня: ${signed(F(t, "money.today"))} (вчера ${signed(F(t, "money.yesterday"))})` });
  const tk = schema.tasks;
  const [done] = await db().select({ n: sql<number>`count(*)::int` }).from(tk).where(and(eq(tk.status, "done"), gte(tk.doneAt, from), lt(tk.doneAt, to)));
  facts["tasks.done.today"] = done.n;
  L.push({ key: "tasks", href: "/tasks", text: `Задач закрыто: ${done.n}, просрочено сейчас: ${F(t, "tasks.overdue")}` });
  if (c.biz.includes("homestory") && F(t, "debt.orders")) L.push({ key: "debt", href: "/finance#debts", text: `Должны: ${eur(F(t, "debt.cents"))} (просрочено ${eur(F(t, "debt.late"))})` });
  // закрыт ли день
  const day = ymd(c.now);
  const users = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(and(eq(schema.users.active, true), sql`${schema.users.job} in ('admin','manager','master')`));
  const keys = c.biz.flatMap((b) => users.map((u) => closeRefKey(b, day, u.id)));
  const closed = keys.length ? await db().select({ data: tk.data, key: tk.refKey }).from(tk).where(sql`${tk.refKey} in ${keys}`) : [];
  facts["dayclose.done"] = closed.length;
  const diffs = closed.map((x) => Number((x.data as { cashDiffCents?: number }).cashDiffCents ?? 0)).filter((d) => Math.abs(d) > 500);
  facts["dayclose.cashdiff.count"] = diffs.length;
  L.push({ key: "dayclose", href: "/?close=day", text: closed.length ? `День закрыт: ${closed.length}${diffs.length ? `, расхождение кассы: ${diffs.length}` : ""}` : "День ещё не закрыт" });
  if (polar) {
    const next = dayRange(ymd(addRigaDays(from, 1)));
    const [n] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.bookings).where(and(gte(schema.bookings.startsAt, next.from), lt(schema.bookings.startsAt, next.to), sql`${schema.bookings.status} <> 'cancelled'`));
    facts["tomorrow.bookings"] = n.n;
    L.push({ key: "tomorrow", href: "/bookings", text: `Завтра записей: ${n.n}` });
  }
  return { lines: L, facts, actions: [{ label: "Закрыть день", href: "/?close=day" }, { label: "Открыть панель", href: "/" }] };
}

/** Неделя: HomeStory, задачи, долги, команда. */
async function weekly(c: Ctx, t: OwnerToday): Promise<{ lines: DigestLine[]; facts: Record<string, number>; actions: Digest["actions"] }> {
  const p = periods(c.now);
  const prevFrom = addRigaDays(p.weekFrom, -7);
  const L: DigestLine[] = [], facts: Record<string, number> = {};
  const [cur, prev] = await Promise.all([kpis(c.biz, p.weekFrom, c.now), kpis(c.biz, prevFrom, p.weekFrom)]);
  const rev = await Promise.all([revenueCentsOf(c.biz, p.weekFrom, c.now), revenueCentsOf(c.biz, prevFrom, p.weekFrom)]);
  facts["week.revenue"] = rev[0]; facts["week.revenue.prev"] = rev[1];
  const dlt = rev[1] > 0 ? Math.round(((rev[0] - rev[1]) / rev[1]) * 100) : null;
  L.push({ key: "revenue", href: "/finance", text: `Получено за 7 дней: ${eur(rev[0])}${dlt !== null ? ` (${dlt > 0 ? "+" : ""}${dlt}% к прошлым 7 дням)` : ""}` });
  if (c.biz.includes("polar")) {
    facts["week.polar.visits"] = cur.polar.visits ?? 0; facts["week.polar.first"] = cur.polar.firstVisits ?? 0;
    L.push({ key: "polar", href: "/bookings", text: `Polar: ${cur.polar.visits ?? 0} ${plural(cur.polar.visits ?? 0, "визит", "визита", "визитов")}, новых гостей ${cur.polar.firstVisits ?? 0} (раньше ${prev.polar.visits ?? 0} / ${prev.polar.firstVisits ?? 0})` });
  }
  if (c.biz.includes("homestory")) {
    const q = schema.quotes;
    const [qs] = await db().select({ sent: sql<number>`count(*) filter (where ${q.sentAt} >= ${p.weekFrom.toISOString()}::timestamptz)::int`, acc: sql<number>`count(*) filter (where ${q.acceptedAt} >= ${p.weekFrom.toISOString()}::timestamptz)::int` }).from(q);
    facts["week.hs.leads"] = cur.homestory.leads; facts["week.hs.won"] = cur.homestory.won; facts["week.hs.quotes.sent"] = qs.sent; facts["week.hs.quotes.accepted"] = qs.acc; facts["week.hs.inwork"] = cur.homestory.ordersInWork ?? 0;
    L.push({ key: "hs", href: "/orders", text: `HomeStory: новых сделок ${cur.homestory.leads}, выиграно ${cur.homestory.won}, КП отправлено ${qs.sent}, принято ${qs.acc}` });
    L.push({ key: "hs.orders", href: "/orders", text: `Заказов в работе: ${cur.homestory.ordersInWork ?? 0}, застряло: ${F(t, "orders.stuck")}` });
    const rows = await debts(c.now);
    facts["debt.top.count"] = Math.min(rows.length, 3);
    L.push({ key: "debt", href: "/finance#debts", text: rows.length ? `Долги: ${eur(F(t, "debt.cents"))} по ${rows.length} ${plural(rows.length, "заказу", "заказам", "заказам")}, просрочено ${eur(F(t, "debt.late"))}` : "Долгов нет" });
  }
  const tk = schema.tasks;
  const [closedW] = await db().select({ n: sql<number>`count(*)::int` }).from(tk).where(and(eq(tk.status, "done"), gte(tk.doneAt, p.weekFrom), lt(tk.doneAt, c.now)));
  facts["week.tasks.done"] = closedW.n;
  L.push({ key: "tasks", href: "/tasks", text: `Задач закрыто за неделю: ${closedW.n}, просрочено сейчас: ${F(t, "tasks.overdue")}` });
  const byUser = await db().select({ name: schema.users.name, n: sql<number>`count(*)::int` }).from(tk).innerJoin(schema.users, eq(schema.users.id, tk.assigneeId))
    .where(and(eq(tk.status, "done"), gte(tk.doneAt, p.weekFrom), lt(tk.doneAt, c.now))).groupBy(schema.users.name).orderBy(sql`count(*) desc`).limit(3);
  if (byUser.length || t.team.length) {
    L.push({ key: "team", href: "/tasks", text: `Команда, закрыто задач: ${byUser.map((u) => `${u.name.split(" ")[0]}: ${u.n}`).join(" · ") || "—"}${t.team.length ? `; просрочено задач — ${t.team.slice(0, 3).map((x) => `${x.name === "Без исполнителя" ? "без исполнителя" : x.name.split(" ")[0]}: ${x.n}`).join(" · ")}` : ""}` });
  }
  return { lines: L, facts, actions: [{ label: "Открыть панель", href: "/" }, { label: "Все цифры", href: "/finance" }] };
}

export async function digest(kind: DigestKind, opts: { biz?: Business[]; now?: Date; session?: Session | null; /** Уже загруженные данные панели (страница «Сегодня» не считает всё дважды). */ today?: OwnerToday } = {}): Promise<Digest> {
  const now = opts.now ?? new Date();
  const biz = opts.biz ?? opts.session?.businesses ?? ["polar", "homestory"];
  const c: Ctx = { biz, now, session: opts.session };
  const t = opts.today ?? await ownerToday(biz, now, opts.session);
  const part = kind === "daily" ? await daily(c, t) : kind === "evening" ? await evening(c, t) : await weekly(c, t);
  const title = `${kind === "daily" ? "Утро" : kind === "evening" ? "Вечер" : "Неделя"} · ${dateLabel(now)}`;
  const lines = part.lines.slice(0, DIGEST_MAX_LINES - 1);
  const extra = ("facts" in part ? part.facts : {}) as Record<string, number>;
  const facts: Record<string, number> = { ...(t.facts as Record<string, number>), ...extra };
  return { kind, title, at: now, biz, lines, facts, actions: part.actions, text: [title, ...lines.map((l) => l.text)].join("\n") };
}

