/**
 * P9, часть 3: отчёт месяца и карточка «Закрыть <месяц>?».
 *  - Все цифры берёт код из `lib/numbers` (`monthResult`); ИИ пишет ОДНУ фразу со ссылками `{f:id}` и не видит чужих чисел:
 *    любая цифра, слово-число или неизвестная ссылка → фраза отклоняется, показываем фразу кода (`verdict`).
 *  - Карточка закрытия создаётся, только если месяц закончился, не закрыт и красных проверок нет. Закрывает владелец своим «Да»
 *    (`closeMonthByApproval` проверяет роль ещё раз); уровнем автономии это не включается никогда.
 */
import { z } from "zod";
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { t as tl } from "@/i18n";
import { ymd } from "@/lib/time";
import { defineAgent } from "../define-agent";
import { runAgent } from "../run-agent";
import { SYSTEM, withTx } from "@/lib/mutate";
import { renderWithFacts, formatFact, type Fact } from "@/lib/marketing/ai/render";

export type MonthReport = {
  period: string; sentence: string; sentenceBy: "ai" | "code"; runId: string | null;
  figures: { label: string; text: string }[]; blockers: string[]; closable: boolean; state: "running" | "open" | "closed";
  uncategorized: number;
};

const FactIn = z.object({ id: z.string(), label: z.string(), value: z.union([z.number(), z.string()]), unit: z.enum(["cents", "count", "pct", "ratio", "text", "eur", "date"]) });
const Input = z.object({ period: z.string(), facts: z.array(FactIn).max(20), blockers: z.number().int().min(0), closable: z.boolean() });
type ReportIn = z.infer<typeof Input>;
const Output = z.object({ sentence: z.string().min(3).max(220).describe("one sentence for the owner; every figure only as {f:fact_id}") });

export const MONTH_REPORT_RULES = [
  "You write ONE short sentence about a finished month for the owner of two small businesses, in Russian, polite formal address, no advice.",
  "Every figure must be a reference like {f:result} to an id in `figures`. Never write a digit, a sum, a percentage or a number in words yourself, never compute or round.",
  "Say what the result is and whether anything blocks closing the month (`blockers` > 0 means yes). Do not call the month closed: only the owner closes it.",
  "Do not mention people, clients or health. Do not add links.",
].join("\n");

export const monthReportAgent = defineAgent({
  key: "finance_month_report", version: 1, title: "Month report in one sentence",
  purpose: "Write one sentence about the month using only fact references.",
  model: "fast", feature: "finance", input: Input, output: Output, instructions: MONTH_REPORT_RULES,
  budgetHint: { maxOutputTokens: 300, timeoutMs: 25_000 }, manualStep: false, approval: null,
  context: (_e, input: ReportIn) => ({ classes: ["C1"], facts: { month: input.period, figures: input.facts, blockers: input.blockers, closable: input.closable } }),
  validate(out, ctx) {
    const figures = ((ctx.facts as { figures?: Fact[] }).figures ?? []) as Fact[];
    const r = renderWithFacts(out.sentence, figures, { maxLen: 240 });
    return r.ok ? [] : r.issues;
  },
});

/** Сессия «как у владельца» для чтения цифр системой (без пользователя за кнопкой). */
async function ownerSession() {
  const [u] = await db().select().from(schema.users).where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true))).orderBy(schema.users.createdAt).limit(1);
  if (!u) return null;
  const { sessionFromUser } = await import("@/lib/auth");
  return sessionFromUser(u);
}

const prevMonth = (now: Date) => { const [y, m] = ymd(now).slice(0, 7).split("-").map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
export { prevMonth };

/** Цифры месяца (только из lib/numbers) и ссылки на них. */
export async function monthFacts(period: string, now = new Date()): Promise<{ facts: Fact[]; verdict: string } | null> {
  const s = await ownerSession();
  if (!s) return null;
  const { monthResult } = await import("@/lib/numbers/month-result");
  const r = await monthResult(s, period, ymd(now), now);
  if (!r) return null;
  const facts: Fact[] = [];
  const add = (id: string, label: string, value: number | null | undefined, unit: Fact["unit"] = "cents") => { if (typeof value === "number" && Number.isFinite(value)) facts.push({ id, label, value, unit }); };
  add("result", tl("decisions.fin.figResult"), r.total.value);
  add("revenue", tl("decisions.fin.figRevenue"), r.total.revenueCents);
  add("expenses", tl("decisions.fin.figExpenses"), r.total.expensesCents);
  add("ads", tl("decisions.fin.figAds"), r.total.adsCents);
  add("received", tl("decisions.fin.figReceived"), r.receivedTotal.value);
  add("owed", tl("decisions.fin.figOwed"), r.owedTotal.value);
  return { facts, verdict: r.verdict };
}

export async function buildMonthReport(period: string, now = new Date(), opts: { useAi?: boolean } = {}): Promise<MonthReport> {
  const { runChecklist, failing, getClose } = await import("@/lib/reports/close");
  const closed = (await getClose(period))?.status === "closed";
  const running = period >= ymd(now).slice(0, 7);
  const checks = await runChecklist(period, now);
  const bad = failing(checks);
  const [unc] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.expenses).where(and(eq(schema.expenses.status, "confirmed"), eq(schema.expenses.category, "other"), sql`to_char(${schema.expenses.spentOn}, 'YYYY-MM') = ${period}`));
  const mf = await monthFacts(period, now);
  const facts = mf?.facts ?? [];
  const figures = facts.map((f) => ({ label: f.label, text: formatFact(f) }));
  const closable = !running && !closed && bad.length === 0;
  let sentence = mf?.verdict ?? tl("decisions.fin.noFigures");
  let by: "ai" | "code" = "code";
  let runId: string | null = null;
  if (opts.useAi !== false && facts.length) {
    const r = await runAgent<ReportIn, z.infer<typeof Output>>("finance_month_report", null, { period, facts, blockers: bad.length, closable }, SYSTEM, {
      idempotencyKey: `finance.report:${period}:${facts.map((f) => `${f.id}=${f.value}`).join(",")}:${bad.length}`, noManualStep: true,
    });
    if (r.mode === "ai" && r.output) {
      const rendered = renderWithFacts(r.output.sentence, facts, { maxLen: 240 });
      if (rendered.ok) { sentence = rendered.text; by = "ai"; runId = r.runId; }
    }
  }
  return { period, sentence, sentenceBy: by, runId, figures, blockers: bad.map((c) => c.note ?? c.label), closable, state: closed ? "closed" : running ? "running" : "open", uncategorized: unc?.n ?? 0 };
}

export type OfferResult = { approvalId: string | null; reason: "created" | "exists" | "blocked" | "running" | "closed" | "no_data" };

/** Карточка «Закрыть <месяц>?». Месяц остаётся открытым, пока владелец не нажмёт «Да». */
export async function offerClose(period: string, report: MonthReport, now = new Date()): Promise<OfferResult> {
  if (report.state === "closed") return { approvalId: null, reason: "closed" };
  if (report.state === "running") return { approvalId: null, reason: "running" };
  if (!report.closable) return { approvalId: null, reason: "blocked" };
  const [existing] = await db().select({ id: schema.approvals.id }).from(schema.approvals).where(and(eq(schema.approvals.kind, "month.close"), eq(schema.approvals.status, "pending"), sql`${schema.approvals.payload}->>'period' = ${period}`)).limit(1);
  if (existing) return { approvalId: existing.id, reason: "exists" };
  const { describeMonthClose } = await import("@/lib/reports/close");
  const { requestApproval } = await import("@/lib/approvals");
  const { deliverMany } = await import("@/lib/notify");
  const { monthLabel } = await import("@/lib/reports/period");
  await db().insert(schema.monthCloses).values({ period }).onConflictDoNothing();
  const [row] = await db().select().from(schema.monthCloses).where(eq(schema.monthCloses.period, period));
  const d = await describeMonthClose(row.id, now);
  if (!d) return { approvalId: null, reason: "no_data" };
  const a = await withTx((tx) => requestApproval(tx, {
    kind: "month.close", entity: { type: "month_close", id: row.id }, title: tl("decisions.fin.closeQuestion", { month: monthLabel(period) }), summary: d.summary,
    preview: d.preview, checks: d.checks, risk: "high", amountCents: null, requestedBy: null, business: null, reversible: true, entityVersion: d.entityVersion,
    payload: { period, force: false, requestedBy: null, proposedBy: "ai" }, why: report.sentence, aiRunId: report.runId, dedupeKey: `finance.close:${period}:${row.reopenCount}`, now,
  }));
  await deliverMany(a.notificationIds).catch(() => undefined);
  return { approvalId: a.id, reason: "created" };
}

export type FinanceMonthRun = { period: string; categorized: { proposed: number; applied: number; shadow: number }; learned: { corrected: number; lessons: number }; report: MonthReport; close: OfferResult };

/**
 * Порция ежедневного job для воркера: не больше `portion` расходов (и вызовов ИИ) за запуск. Пока разобраны не все — `{ partial: true }`,
 * воркер ставит следующую порцию (`round + 1`); отчёт и карточка закрытия — в последней порции. Всего за день не больше `maxPerRun`.
 */
export async function runFinancePortion(now = new Date(), opts: { portion: number; round?: number; useAi?: boolean }): Promise<FinanceMonthRun | { partial: true; round: number; categorized: { proposed: number; applied: number; shadow: number } }> {
  const { thresholds } = await import("../skills/finance-month/thresholds");
  const round = opts.round ?? 0;
  const period = prevMonth(now);
  const last = (round + 1) * opts.portion >= thresholds.maxPerRun;
  if (round === 0) await (await import("./learn")).learnFromEdits(now);
  const { categorizeMonth } = await import("./categorize");
  const prev = await categorizeMonth(period, now, { useAi: opts.useAi, limit: opts.portion });
  const left = opts.portion - prev.looked;
  const cur = !prev.more && left > 0 ? await categorizeMonth(ymd(now).slice(0, 7), now, { useAi: opts.useAi, limit: left }) : { proposed: 0, applied: 0, shadow: 0, more: !prev.more && left <= 0 };
  const categorized = { proposed: prev.proposed + cur.proposed, applied: prev.applied + cur.applied, shadow: prev.shadow + cur.shadow };
  if (!last && (prev.more || cur.more)) return { partial: true, round, categorized };
  const report = await buildMonthReport(period, now, { useAi: opts.useAi });
  const close = await offerClose(period, report, now);
  return { period, categorized, learned: { corrected: 0, lessons: 0 }, report, close };
}

/** Ежедневный job: категории, уроки из правок, отчёт прошлого месяца, карточка закрытия (один раз). */
export async function runFinanceMonth(now = new Date(), opts: { period?: string; useAi?: boolean } = {}): Promise<FinanceMonthRun> {
  const period = opts.period ?? prevMonth(now);
  const { categorizeMonth } = await import("./categorize");
  const { learnFromEdits } = await import("./learn");
  const learned = await learnFromEdits(now);
  const prev = await categorizeMonth(period, now, { useAi: opts.useAi });
  const cur = period === prevMonth(now) ? await categorizeMonth(ymd(now).slice(0, 7), now, { useAi: opts.useAi }) : { proposed: 0, applied: 0, shadow: 0 };
  const report = await buildMonthReport(period, now, { useAi: opts.useAi });
  const close = await offerClose(period, report, now);
  return { period, categorized: { proposed: prev.proposed + cur.proposed, applied: prev.applied + cur.applied, shadow: prev.shadow + cur.shadow }, learned: { corrected: learned.corrected, lessons: learned.lessons }, report, close };
}
