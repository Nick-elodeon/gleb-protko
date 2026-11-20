/**
 * Month close (6B). A checklist of automatic checks (an EXTENSIBLE list: `registerCloseCheck`, the bank statement package adds its
 * own), a request «Закрыть месяц» that goes through the approval `month.close` (owner only, `finance.close`), the close itself
 * (snapshot of the figures, documents of the month become frozen: see `freeze.ts`) and «Открыть заново» (owner, with a reason,
 * audited). Closing is never automatic: the worker only reminds (`syncCloseReminder`).
 */
import { and, desc, eq, lt, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { CloseCheckSnapshot, CloseSnapshot, MonthClose, ProfitSnapshot } from "../db/schema";
import type { Session } from "../auth";
import { can } from "../auth/can";
import { NotFound, UserError } from "../crm/errors";
import { requestApproval, getApprovalPolicy } from "../approvals";
import { hash } from "../approvals/registry";
import { deliverMany } from "../notify";
import { fmtMoney } from "../money";
import { mutate, userActor, withTx, type Actor } from "../mutate";
import { ownerIds } from "../engine/consumers";
import { createTaskOnce, setTaskStatus } from "../crm/tasks";
import { ymd } from "../time";
import { isMonthKey, monthLabel, parsePeriod, shiftMonthKey, type Period } from "./period";
import { loadPnl } from "./pnl";
import { profitLabel } from "../numbers/profit";

export const DRAFT_INVOICE_DAYS = 14;
const RIGA = "Europe/Riga";
const dayOf = (col: unknown) => sql`((${col}) at time zone ${RIGA})::date`;

// ------------------------------------------------------------------ checklist

export type CheckResult = CloseCheckSnapshot & { /** Not applicable now (the data source does not exist): shown, never blocks. */ na?: boolean; href?: string };
export type CheckContext = { period: Period; now: Date };
export type CloseCheck = { key: string; label: string; run: (ctx: CheckContext) => Promise<Omit<CheckResult, "key" | "label">> };

const CHECKS: CloseCheck[] = [];
/** Add (or replace by `key`) a check of the close checklist. Packages that bring new documents (bank statement lines) call it once on import. */
export function registerCloseCheck(c: CloseCheck): void {
  const i = CHECKS.findIndex((x) => x.key === c.key);
  if (i >= 0) CHECKS[i] = c; else CHECKS.push(c);
}
export const closeCheckKeys = () => CHECKS.map((c) => c.key);

const count = async (q: PromiseLike<{ n: number }[]>) => (await q)[0]?.n ?? 0;

registerCloseCheck({
  key: "payments_assigned", label: "Все платежи отнесены (к счёту, заказу, записи, абонементу или сделке)",
  async run({ period }) {
    const p = schema.payments;
    const n = await count(db().select({ n: sql<number>`count(*)::int` }).from(p).where(and(
      sql`${p.voidedAt} is null`, sql`${dayOf(p.paidAt)} >= ${period.from}::date`, sql`${dayOf(p.paidAt)} < ${period.to}::date`,
      sql`${p.invoiceId} is null and ${p.orderId} is null and ${p.bookingId} is null and ${p.passId} is null and ${p.dealId} is null`)));
    return { ok: n === 0, count: n, note: n ? `платежей без отнесения: ${n}` : undefined, href: `/finance?month=${period.months[0]}` };
  },
});
registerCloseCheck({
  key: "draft_receipts", label: "Нет черновиков чеков",
  async run() {
    const e = schema.expenses;
    const n = await count(db().select({ n: sql<number>`count(*)::int` }).from(e).where(eq(e.status, "draft"))); // a draft has no date yet: any draft may belong to the month
    return { ok: n === 0, count: n, note: n ? `черновиков чеков: ${n}` : undefined, href: "/finance/expenses?status=draft" };
  },
});
registerCloseCheck({
  key: "draft_invoices", label: `Нет счетов-черновиков старше ${DRAFT_INVOICE_DAYS} дней`,
  async run({ period, now }) {
    const i = schema.invoices;
    const before = new Date(now.getTime() - DRAFT_INVOICE_DAYS * 86_400_000);
    const n = await count(db().select({ n: sql<number>`count(*)::int` }).from(i).where(and(eq(i.status, "draft"), lt(i.createdAt, before))));
    return { ok: n === 0, count: n, note: n ? `старых черновиков счетов: ${n}` : undefined, href: "/finance/invoices?status=draft&all=1" };
  },
});
registerCloseCheck({
  key: "unconfirmed_expenses", label: "Нет неподтверждённых расходов (ждут решения)",
  async run({ period }) {
    const e = schema.expenses;
    const n = await count(db().select({ n: sql<number>`count(*)::int` }).from(e).where(and(eq(e.status, "needs_approval"),
      sql`coalesce(${e.spentOn}, ${dayOf(e.createdAt)}) < ${period.to}::date`)));
    return { ok: n === 0, count: n, note: n ? `расходов ждут утверждения: ${n}` : undefined, href: "/finance/expenses?status=needs_approval" };
  },
});
// Bank statement lines (package 6A): operations of the period that nobody has matched or ignored yet.
registerCloseCheck({
  key: "bank_unmatched", label: "Нет несопоставленных операций банка",
  async run({ period }) {
    const [r] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.bankLines)
      .where(and(eq(schema.bankLines.status, "open"), sql`${schema.bankLines.bookedOn} >= ${period.from}::date`, sql`${schema.bankLines.bookedOn} < ${period.to}::date`));
    const n = r?.n ?? 0;
    return n ? { ok: false, count: n, note: `Несопоставленных операций: ${n}`, href: "/finance/bank" } : { ok: true, count: 0 };
  },
});

export async function runChecklist(periodKey: string, now = new Date()): Promise<CheckResult[]> {
  const period = parsePeriod(periodKey);
  if (!period) throw new UserError("Неверный период.", 422);
  const out: CheckResult[] = [];
  for (const c of CHECKS) {
    const r = await c.run({ period, now }).catch((e) => ({ ok: false, count: 1, note: `проверка не выполнилась: ${(e as Error).message.slice(0, 80)}` }));
    out.push({ key: c.key, label: c.label, ...r });
  }
  return out;
}
export const failing = (cs: CheckResult[]) => cs.filter((c) => !c.ok && !c.na);

// ------------------------------------------------------------------ state

export async function getClose(periodKey: string): Promise<MonthClose | null> {
  const [r] = await db().select().from(schema.monthCloses).where(eq(schema.monthCloses.period, periodKey));
  return r ?? null;
}
export async function listCloses(limit = 24): Promise<MonthClose[]> {
  return db().select().from(schema.monthCloses).orderBy(desc(schema.monthCloses.period)).limit(limit);
}
export async function closedPeriods(): Promise<Set<string>> {
  const rows = await db().select({ p: schema.monthCloses.period }).from(schema.monthCloses).where(eq(schema.monthCloses.status, "closed"));
  return new Set(rows.map((r) => r.p));
}

/** The month a close may be asked for: completed months only (the current month is still running). */
export function assertClosable(periodKey: string, now = new Date()): void {
  if (!isMonthKey(periodKey)) throw new UserError("Закрывается календарный месяц, например 2026-10.", 422);
  if (periodKey >= ymd(now).slice(0, 7)) throw new UserError("Текущий месяц ещё не закончился: закрывать можно только завершённые месяцы.", 409);
}

async function ensureRow(periodKey: string): Promise<MonthClose> {
  await db().insert(schema.monthCloses).values({ period: periodKey }).onConflictDoNothing();
  return (await getClose(periodKey))!;
}

/**
 * W2 (П4): the snapshot also freezes the AD MONEY inside the result and the VAT policy it was counted under, so a later change of the cabinet data, of a
 * platform bill or of `finance.ads_vat_refundable` cannot move the numbers of a closed month. Stored in the same `snapshot` jsonb (the type of the schema file
 * is the base; the extra keys are optional, an old snapshot simply has none).
 */
export type CloseSnapshotV2 = CloseSnapshot;

export async function snapshotOf(periodKey: string, checks: CheckResult[], forced: boolean, now: Date): Promise<CloseSnapshotV2> {
  const [cash, accrual, polar, hs] = await Promise.all([
    loadPnl(periodKey, "cash", "both", now), loadPnl(periodKey, "accrual", "both", now), loadPnl(periodKey, "cash", "polar", now), loadPnl(periodKey, "cash", "homestory", now),
  ]);
  const a = cash.ads;
  return {
    cash: { revenueCents: cash.revenue.totalCents, expensesCents: cash.expenses.totalCents, resultCents: cash.resultCents },
    accrual: { revenueCents: accrual.revenue.totalCents, expensesCents: accrual.expenses.totalCents, resultCents: accrual.resultCents },
    vat: { outputCents: accrual.vat.outputCents, inputCents: accrual.vat.inputCents },
    receivablesCents: accrual.receivables.totalCents,
    checks: checks.map(({ key, label, ok, count: n, note }) => ({ key, label, ok, count: n, note })), forced,
    ads: { cents: a.cents, netCents: a.netCents, vatCents: a.vatCents, source: a.source, refundable: a.refundable, vatAssumed: a.vatAssumed, unassignedCents: a.unassignedCents, asOf: a.asOf },
    profit: { totalCents: cash.resultCents, polarCents: polar.resultCents, homestoryCents: hs.resultCents, unallocatedCents: polar.resultCents + hs.resultCents - cash.resultCents, label: profitLabel(a) },
  };
}

/** W2 (П5/П4): the profit of the closed month per business in its own column (`month_closes.profit_snapshot`); the same numbers as `snapshot.profit`, in the shape the reports read. */
export async function profitSnapshotOf(periodKey: string, now: Date): Promise<ProfitSnapshot> {
  const [cash, polar, hs] = await Promise.all([loadPnl(periodKey, "cash", "both", now), loadPnl(periodKey, "cash", "polar", now), loadPnl(periodKey, "cash", "homestory", now)]);
  const one = (r: typeof cash) => ({ revenueCents: r.revenue.totalCents, expensesCents: r.expenses.totalCents, adsSpendCents: r.ads.cents, profitCents: r.resultCents });
  return {
    computedAt: now.toISOString(), byBusiness: { polar: one(polar), homestory: one(hs) }, totalProfitCents: cash.resultCents,
    assumptions: { adsVatRefundable: cash.ads.refundable, vatAssumed: cash.ads.vatAssumed, label: profitLabel(cash.ads) },
  };
}

/** What the approval card shows: figures and checklist, built here from the database. */
export async function describeMonthClose(closeId: string, now = new Date()) {
  const [row] = await db().select().from(schema.monthCloses).where(eq(schema.monthCloses.id, closeId));
  if (!row) return null;
  const checks = await runChecklist(row.period, now);
  const accrual = await loadPnl(row.period, "accrual", "both", now);
  const cash = await loadPnl(row.period, "cash", "both", now);
  const bad = failing(checks);
  return {
    title: `Закрыть месяц: ${monthLabel(row.period)}`,
    summary: `После закрытия платежи, счета и расходы с датой в ${monthLabel(row.period)} заморожены: правка и удаление запрещены, исправления вносятся текущим периодом. «Открыть заново» может только владелец, с причиной.`,
    preview: {
      rows: [
        ["Результат Cash", fmtMoney(cash.resultCents, { decimals: "always" })], ["Результат Accrual", fmtMoney(accrual.resultCents, { decimals: "always" })],
        ["В расходах реклама Meta и Google", `${fmtMoney(cash.ads.cents, { decimals: "always" })}${cash.ads.cents > 0 && !cash.ads.refundable ? " (с НДС, он не возвращается: допущение)" : ""}`],
        ["PVN: начислено / к вычету", `${fmtMoney(accrual.vat.outputCents, { decimals: "always" })} / ${fmtMoney(accrual.vat.inputCents, { decimals: "always" })}`],
        ["Непогашенные счета", fmtMoney(accrual.receivables.totalCents, { decimals: "always" })],
      ] as [string, string][],
    },
    checks: checks.map((c) => ({ label: c.na ? `${c.label} (не подключено)` : c.label, ok: c.ok })),
    risk: "high" as const, amountCents: null, business: null as null, reversible: true,
    entityVersion: hash(bad.map((c) => [c.key, c.count])),
  };
}

// ------------------------------------------------------------------ request → approval → close

export async function requestClose(session: Session, periodKey: string, opts: { force?: boolean; now?: Date } = {}): Promise<{ approvalId: string; close: MonthClose; failing: CheckResult[] }> {
  if (!can(session, "finance.close")) throw new UserError("Месяц закрывает только владелец.", 403);
  const now = opts.now ?? new Date();
  assertClosable(periodKey, now);
  const existing = await getClose(periodKey);
  if (existing?.status === "closed") throw new UserError(`${monthLabel(periodKey)} уже закрыт.`, 409);
  const checks = await runChecklist(periodKey, now);
  const bad = failing(checks);
  if (bad.length && !opts.force) {
    throw new UserError(`Не пройдены проверки: ${bad.map((c) => c.note ?? c.label).join("; ")}. Исправьте или закройте с замечаниями.`, 409, { code: "checks_failed", failing: bad.map((c) => c.key) });
  }
  const row = await ensureRow(periodKey);
  const d = (await describeMonthClose(row.id, now))!;
  const r = await withTx(async (tx) => {
    const a = await requestApproval(tx, {
      kind: "month.close", entity: { type: "month_close", id: row.id }, title: d.title, summary: d.summary, preview: d.preview, checks: d.checks, risk: d.risk, amountCents: null,
      // requestedBy stays empty on purpose: the owner who pressed the button is the one who decides (a second, deliberate click in «Решения»)
      requestedBy: null, business: null, reversible: true, entityVersion: d.entityVersion,
      payload: { period: periodKey, force: bad.length > 0, requestedBy: session.userId }, why: bad.length ? `Закрыто с замечаниями: ${bad.length}` : "Все проверки пройдены.",
    });
    await mutate(tx, { entityType: "month_close", entityId: row.id, action: "update", actor: userActor(session.userId), changes: { closeRequested: [null, periodKey], forced: [null, bad.length > 0] } });
    return a;
  });
  await deliverMany(r.notificationIds);
  return { approvalId: r.id, close: row, failing: bad };
}

/** `month.close` approved: freeze the month. Called by the kind's `run` (owner only, re-checked here). */
export async function closeMonthByApproval(approvalId: string, now = new Date()): Promise<MonthClose> {
  const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, approvalId));
  if (!a || a.kind !== "month.close" || a.status !== "approved" || !a.entityId || !a.decidedBy) throw new Error("Нет утверждённого запроса на закрытие.");
  const [u] = await db().select({ role: schema.users.role, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, a.decidedBy));
  if (!u?.active || u.role !== "owner") throw new Error("Месяц закрывает только владелец.");
  const payload = a.payload as { period?: string; force?: boolean };
  const [row0] = await db().select().from(schema.monthCloses).where(eq(schema.monthCloses.id, a.entityId));
  if (!row0 || row0.period !== payload.period) throw new Error("Запрос относится к другому месяцу.");
  assertClosable(row0.period, now);
  const checks = await runChecklist(row0.period, now);
  const bad = failing(checks);
  if (bad.length && !payload.force) throw new Error(`Проверки не пройдены: ${bad.map((c) => c.note ?? c.label).join("; ")}`);
  const snapshot = await snapshotOf(row0.period, checks, bad.length > 0, now);
  const profitSnapshot = await profitSnapshotOf(row0.period, now);
  return withTx(async (tx) => {
    const [row] = await tx.select().from(schema.monthCloses).where(eq(schema.monthCloses.id, row0.id)).for("update");
    if (row.status === "closed") return row;
    const [upd] = await tx.update(schema.monthCloses).set({
      status: "closed", closedAt: now, closedBy: a.decidedBy, approvalId: a.id, snapshot, profitSnapshot, updatedAt: now,
      history: [...row.history, { at: now.toISOString(), by: a.decidedBy, action: "closed" as const, forced: bad.length > 0 }],
    }).where(eq(schema.monthCloses.id, row.id)).returning();
    await mutate(tx, {
      entityType: "month_close", entityId: row.id, action: "status", actor: userActor(a.decidedBy),
      changes: { status: [row.status, "closed"], period: [null, row.period], forced: [null, bad.length > 0] },
      event: { name: "month.closed", data: { period: row.period, forced: bad.length > 0 }, business: null, dedupeKey: `month.closed:${row.id}:${row.reopenCount}` },
    });
    return upd;
  });
}

export async function reopenMonth(session: Session, periodKey: string, reason: string, now = new Date()): Promise<MonthClose> {
  if (!can(session, "finance.close")) throw new UserError("Открыть месяц заново может только владелец.", 403);
  const why = reason?.trim() ?? "";
  if (why.length < 5) throw new UserError("Напишите причину (не короче 5 символов): она попадёт в журнал.", 422);
  return withTx(async (tx) => {
    const [row] = await tx.select().from(schema.monthCloses).where(eq(schema.monthCloses.period, periodKey)).for("update");
    if (!row || row.status !== "closed") throw new UserError("Этот месяц не закрыт.", 409);
    const [upd] = await tx.update(schema.monthCloses).set({
      status: "open", reopenedAt: now, reopenedBy: session.userId, reopenReason: why.slice(0, 500), reopenCount: row.reopenCount + 1, updatedAt: now,
      history: [...row.history, { at: now.toISOString(), by: session.userId, action: "reopened" as const, reason: why.slice(0, 500) }],
    }).where(eq(schema.monthCloses.id, row.id)).returning();
    await mutate(tx, {
      entityType: "month_close", entityId: row.id, action: "status", actor: userActor(session.userId),
      changes: { status: ["closed", "open"], reason: [null, why.slice(0, 500)], reopenCount: [row.reopenCount, row.reopenCount + 1] },
      event: { name: "month.reopened", data: { period: row.period, reason: why.slice(0, 200) }, business: null, dedupeKey: `month.reopened:${row.id}:${row.reopenCount + 1}` },
    });
    return upd;
  });
}

export async function getCloseById(id: string): Promise<MonthClose> {
  const [r] = await db().select().from(schema.monthCloses).where(eq(schema.monthCloses.id, id));
  if (!r) throw new NotFound("Закрытие не найдено.");
  return r;
}

// ------------------------------------------------------------------ reminder (worker)

/**
 * From the 3rd of the month: a task for the owner «Закройте прошлый месяц» if the previous month is not closed. One task per month
 * (`refKey`), never closes anything itself. When the month is closed, its open reminder is completed. Returns what happened.
 */
export async function syncCloseReminder(now = new Date()): Promise<{ created: boolean; completed: number; period: string }> {
  const today = ymd(now);
  const prev = shiftMonthKey(today.slice(0, 7), -1);
  const refKey = `month_close:${prev}:reminder`;
  const closed = (await getClose(prev))?.status === "closed";
  if (closed) {
    const open = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.refKey, refKey), eq(schema.tasks.done, false)));
    for (const t of open) await withTx((tx) => setTaskStatus(tx, t.id, "done", { kind: "system" }, { onlyIfOpen: true }));
    return { created: false, completed: open.length, period: prev };
  }
  if (Number(today.slice(8, 10)) < 3) return { created: false, completed: 0, period: prev };
  const owners = await ownerIds();
  const due = new Date(now);
  const t = await withTx((tx) => createTaskOnce(tx, {
    refKey, title: `Закройте прошлый месяц: ${monthLabel(prev)}`,
    description: "Откройте «Деньги → Закрытие месяца», пройдите чек-лист и нажмите «Закрыть месяц». Потом скачайте пакет для бухгалтера. Автоматически месяц не закрывается.",
    dueAt: due, remindAt: due, priority: "high", assigneeId: owners[0] ?? null, subjectType: "month_close", subjectId: prev,
  }, { kind: "system" }));
  return { created: !!t, completed: 0, period: prev };
}


