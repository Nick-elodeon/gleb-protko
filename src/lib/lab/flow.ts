/**
 * The move machine in action (SPEC §4.7): `requestMove()` checks the transition (transitions.ts), then either applies it at
 * once (a person who holds the authority presses the button — the person is the approver) or asks for an approval of the
 * kind `lab.*` (an employee, or an AI step: nobody approves their own request). `moveApproved()` is what the approval does
 * after «Утвердить».
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Approval, LabItem } from "../db/schema";
import type { Session } from "../auth";
import { UserError } from "../crm/errors";
import { holdsAuthority, requestApproval, type ApprovalRisk } from "../approvals";
import { deliverMany } from "../notify";
import { mutate, withTx, type Actor, type Tx } from "../mutate";
import { addRigaDays } from "../time";
import { actorOf, assertWrite, emitLab, expData, itemVersion, L, lockItem, rawData, writeItem } from "./core";
import { cancelExperiment } from "./experiments";
import { evaluate, measurementsOf, syncAuto } from "./measure";
import { baselineNow, labMetric } from "./metrics";
import { applyDecision, appliedNote, createPrepTasks, latestReport, writeReportDraft } from "./reports";
import { checkTransition, type Target, type TransitionCtx } from "./transitions";
import { DECISION_LABEL, DecisionBody, LAB_APPROVAL, STEP_LABEL, labCode, type DecisionKind, type LabApprovalKind } from "./types";
import { VERDICT_WORD, fmtMetricValue } from "./verdict";
import { lessonAfterClose } from "./content-ab";

export type MoveOpts = { reason?: string | null; decision?: DecisionKind | null; why?: string; aiRunId?: string | null; now?: Date; viaApprovalId?: string | null };
export type MoveResult =
  | { applied: true; item: LabItem; note?: string }
  | { applied: false; item: LabItem; approvalId: string; kind: LabApprovalKind; notificationIds: string[] };

async function buildCtx(tx: Tx, item: LabItem, opts: MoveOpts, now: Date): Promise<TransitionCtx> {
  const d = expData(item);
  const rep = (await tx.select().from(schema.labReports).where(and(eq(schema.labReports.itemId, item.id), eq(schema.labReports.kind, "report"), eq(schema.labReports.status, "draft"))).limit(1))[0];
  const dec = (await tx.select().from(schema.labReports).where(and(eq(schema.labReports.itemId, item.id), eq(schema.labReports.kind, "decision"), eq(schema.labReports.status, "draft"))).orderBy(desc(schema.labReports.version)).limit(1))[0];
  const decision = dec ? (DecisionBody.safeParse(dec.body).data?.decision ?? null) : opts.decision ?? null;
  return { item, data: d, metric: labMetric(d.metric_key), now, hasReport: !!rep, decision, reason: opts.reason };
}

const riskOf = (c: TransitionCtx, kind: LabApprovalKind): ApprovalRisk => {
  if (kind === LAB_APPROVAL.launch) return c.data.touches_price ? "high" : (c.data.budget_cents ?? 0) > 0 ? "medium" : "low";
  if (kind === LAB_APPROVAL.decision) return "medium";
  return "low";
};

async function previewOf(tx: Tx, item: LabItem, c: TransitionCtx, kind: LabApprovalKind): Promise<{ summary: string; preview: Record<string, unknown>; checks: { label: string; ok: boolean }[] }> {
  const d = c.data, m = c.metric;
  if (kind === LAB_APPROVAL.hypotheses) {
    return {
      summary: `Если ${d.if}, то ${d.then}, потому что ${d.because}`,
      preview: { "Если": d.if, "То": d.then, "Потому что": d.because, "Метрика": m?.label ?? "—", "Было": fmtMetricValue(m ?? { unit: "count", agg: "sum" }, d.baseline ?? null) },
      checks: [{ label: "Есть «если — то — потому что»", ok: true }, { label: m ? `Метрика «${m.label}» из каталога` : "Метрика из каталога", ok: !!m }, { label: "База «было» посчитана из данных", ok: d.baseline != null }],
    };
  }
  if (kind === LAB_APPROVAL.launch) {
    const money = (d.budget_cents ?? 0) > 0;
    return {
      summary: `Запуск на ${d.duration_days} дн${money ? `, бюджет ${(d.budget_cents! / 100).toLocaleString("ru-RU")} €` : ""}${d.touches_price ? ", затрагивает цену или оффер" : ""}`,
      preview: { "Канал": d.channel || "—", "Аудитория": d.audience || "—", "Срок": `${d.duration_days} дн`, "Бюджет": money ? `${d.budget_cents! / 100} €` : "0 €", "Решение заранее": d.success_rule ? `успех ${d.success_rule.op === "gte" ? "≥" : "≤"} ${d.success_rule.value}${d.stop_rule ? `; убираем ${d.stop_rule.op === "lt" ? "<" : ">"} ${d.stop_rule.value}` : ""}` : "—", "Задачи подготовки": d.prep_tasks.map((t) => t.title) },
      checks: [{ label: "Критерий успеха задан до запуска", ok: !!d.success_rule }, { label: m ? `Срок не меньше ${m.min_days} дн (минимум метрики)` : "Метрика выбрана", ok: !!m && (d.duration_days ?? 0) >= m.min_days }, { label: "Деньги, цена или оффер: нужно ваше решение", ok: !(money || d.touches_price) }],
    };
  }
  if (kind === LAB_APPROVAL.report) {
    const rep = (await tx.select().from(schema.labReports).where(and(eq(schema.labReports.itemId, item.id), eq(schema.labReports.kind, "report"), eq(schema.labReports.status, "draft"))).limit(1))[0];
    const b = (rep?.body ?? {}) as Record<string, unknown>;
    return {
      summary: `Вердикт кода: ${VERDICT_WORD[(rep?.verdict ?? item.verdict ?? "unclear") as keyof typeof VERDICT_WORD]}`,
      preview: { "Что тестировали": b.tested ?? "", "Что получилось": b.got ?? "", "Насколько можно верить": b.trust ?? "", "Что могло обмануть": b.caveats ?? [] },
      checks: [{ label: "Вердикт посчитан кодом, не моделью", ok: true }, { label: "Есть данные за минимальный срок", ok: item.verdict !== "no_data" }],
    };
  }
  const dec = (await tx.select().from(schema.labReports).where(and(eq(schema.labReports.itemId, item.id), eq(schema.labReports.kind, "decision"), eq(schema.labReports.status, "draft"))).orderBy(desc(schema.labReports.version)).limit(1))[0];
  const b = DecisionBody.safeParse(dec?.body);
  return {
    summary: b.success ? `${DECISION_LABEL[b.data.decision]}: задач ${b.data.actions.length}, новых гипотез ${b.data.next_hypotheses.length}` : "Решение",
    preview: b.success ? { "Решение": DECISION_LABEL[b.data.decision], "Оставить": b.data.keep, "Доработать": b.data.improve, "Убрать": b.data.remove, "Задачи": b.data.actions.map((a) => a.title), "Следующие гипотезы": b.data.next_hypotheses } : {},
    checks: [{ label: "Вердикт «Работает» для масштабирования", ok: b.success && (b.data.decision !== "scale" || item.verdict === "works") }],
  };
}

/** Do the move. The item is locked and the check has passed. */
async function execute(tx: Tx, item: LabItem, to: Target, _c: TransitionCtx, actor: Actor, opts: MoveOpts, now: Date, baselineFresh: number | null): Promise<{ item: LabItem; note?: string }> {
  const from = item.step;
  const audit = (extra: Record<string, [unknown, unknown]> = {}) => ({ step: [from, to] as [unknown, unknown], ...extra });
  const d = expData(item);
  switch (to) {
    case "plan": {
      const row = await writeItem(tx, item, { step: "plan" }, actor, { action: "status", audit: audit() });
      await emitLab(tx, "lab.experiment.accepted", row, { itemId: row.id }, actor, `lab.experiment.accepted:${row.id}`);
      return { item: row };
    }
    case "running": {
      const data = { ...d, ...(baselineFresh != null ? { baseline: baselineFresh } : {}) };
      const row = await writeItem(tx, item, { step: "running", startedAt: now, endsAt: addRigaDays(now, d.duration_days ?? 14), data, verdict: null }, actor, {
        action: "status", audit: audit({ startedAt: [null, now.toISOString()], ...(baselineFresh != null && baselineFresh !== d.baseline ? { baseline: [d.baseline ?? null, baselineFresh] } : {}) }),
      });
      await emitLab(tx, "lab.experiment.started", row, { itemId: row.id }, actor, `lab.experiment.started:${row.id}`);
      await createPrepTasks(tx, row, actor, now);
      return { item: row };
    }
    case "result": {
      const early = !(item.endsAt && now.getTime() >= item.endsAt.getTime());
      const data = { ...rawData(item), ...(early ? { early_reason: (opts.reason ?? "").trim().slice(0, 500) } : {}) };
      const row = await writeItem(tx, item, { step: "result", data }, actor, { action: "status", audit: audit(early ? { early_reason: [null, opts.reason ?? ""] } : {}) });
      await writeReportDraft(tx, row.id, {}, actor, now);
      await emitLab(tx, "lab.experiment.finished", row, { itemId: row.id, early }, actor, `lab.experiment.finished:${row.id}`);
      return { item: (await lockItem(tx, row.id)) };
    }
    case "decision": {
      const rep = await latestReport(item.id, "report", "draft");
      if (rep) await tx.update(schema.labReports).set({ status: "accepted", approvalId: opts.viaApprovalId ?? null }).where(eq(schema.labReports.id, rep.id));
      const row = await writeItem(tx, item, { step: "decision" }, actor, { action: "status", audit: audit() });
      await emitLab(tx, "lab.report.accepted", row, { itemId: row.id }, actor, `lab.report.accepted:${row.id}`);
      return { item: row };
    }
    case "closed": {
      const rep = await latestReport(item.id, "decision", "draft");
      if (!rep) throw new UserError("Сначала выберите решение.");
      const done = await applyDecision(tx, item, rep, actor, now);
      await tx.update(schema.labReports).set({ status: "accepted", approvalId: opts.viaApprovalId ?? null }).where(eq(schema.labReports.id, rep.id));
      const decision = DecisionBody.parse(rep.body).decision;
      const applied = { at: now.toISOString(), task_ids: done.taskIds, draft_ids: done.draftIds };
      const row = await writeItem(tx, item, { step: "closed", data: { ...rawData(item), applied } }, actor, { action: "status", audit: audit({ решение: [null, DECISION_LABEL[decision]] }) });
      if (item.parentId) {
        const [idea] = await tx.select().from(L).where(eq(L.id, item.parentId)).for("update");
        if (idea && idea.kind === "idea" && idea.step === "triaged") await writeItem(tx, idea, { step: "done" }, actor, { action: "status", audit: { step: ["triaged", "done"] } });
      }
      await lessonAfterClose(tx, row, actor);
      await emitLab(tx, "lab.experiment.closed", row, { itemId: row.id, decision }, actor, `lab.experiment.closed:${row.id}`);
      return { item: row, note: appliedNote(done) };
    }
    case "cancelled": {
      return { item: await cancelExperiment(tx, item.id, opts.reason ?? "", actor) };
    }
  }
}

/**
 * Ask for a move. `session` is the person pressing the button; null for the system (an AI result waiting for a person).
 * Throws a `UserError` with the reason when the transition is not allowed.
 */
export async function requestMove(session: Session | null, id: string, to: Target, opts: MoveOpts = {}): Promise<MoveResult> {
  const now = opts.now ?? new Date();
  const pre = await db().select().from(L).where(eq(L.id, id));
  if (!pre[0]) throw new UserError("Карточка не найдена: возможно, её уже убрали.", 409);
  if (session) assertWrite(session, pre[0]);
  if (to === "result") await syncAuto(id, now).catch(() => undefined);
  const metricKey = expData(pre[0]).metric_key;
  const fresh = to === "running" && metricKey ? (await baselineNow(metricKey, now).catch(() => null)) : null;

  const res = await withTx(async (tx): Promise<MoveResult & { ids: string[] }> => {
    const item = await lockItem(tx, id);
    const ctx = await buildCtx(tx, item, opts, now);
    const chk = checkTransition(to, ctx);
    if (!chk.ok) throw new UserError(chk.reason, 409);
    const actor: Actor = session ? actorOf(session) : { kind: "system" };
    const d = ctx.data;
    const self = !!session && holdsAuthority(session, { amountCents: d.budget_cents ?? null, business: item.business });
    if (!chk.approval || self) {
      if (chk.approval && self) await mutate(tx, { entityType: "lab_item", entityId: id, actor, changes: { утверждено: [null, `${session!.name} сам: ${STEP_LABEL[to] ?? to}`] } });
      const r = await execute(tx, item, to, ctx, actor, opts, now, fresh?.enough ? fresh.value : null);
      return { applied: true, item: r.item, note: r.note, ids: [] };
    }
    const spec = await previewOf(tx, item, ctx, chk.approval);
    const ap = await requestApproval(tx, {
      kind: chk.approval, entity: { type: "lab_item", id }, title: `${labCode(item.number)} · ${approvalTitle(chk.approval, item.title, ctx.decision ?? null)}`,
      summary: spec.summary, preview: spec.preview, checks: spec.checks, payload: { to, decision: ctx.decision ?? null, reason: opts.reason ?? null, name: item.title },
      why: opts.why ?? (chk.why ?? ""), risk: riskOf(ctx, chk.approval), reversible: chk.approval !== LAB_APPROVAL.launch && chk.approval !== LAB_APPROVAL.decision,
      amountCents: d.budget_cents ?? null, requestedBy: session?.userId ?? null, business: item.business, aiRunId: opts.aiRunId ?? null,
    });
    return { applied: false, item, approvalId: ap.id, kind: chk.approval, notificationIds: ap.notificationIds, ids: ap.notificationIds };
  });
  await deliverMany(res.ids);
  const { ids, ...out } = res;
  void ids;
  return out;
}

/** Заголовок решения по-человечески: что именно предлагается сделать с пробой. */
const DECISION_ASK: Record<DecisionKind, (t: string) => string> = {
  scale: (t) => `Оставить «${t}» везде?`, iterate: (t) => `Доработать «${t}» и проверить ещё раз?`, kill: (t) => `Убрать «${t}»?`,
};
export const approvalTitle = (k: LabApprovalKind, t: string, decision: DecisionKind | null = null) =>
  ({ [LAB_APPROVAL.hypotheses]: `Принять гипотезу «${t}»`, [LAB_APPROVAL.launch]: `Запустить пробу «${t}»`, [LAB_APPROVAL.report]: `Принять итог «${t}»`, [LAB_APPROVAL.decision]: decision ? DECISION_ASK[decision](t) : `Применить решение по «${t}»` })[k];

/** What a decided approval does (kinds.ts → run). Throws a `UserError` when the card changed so that the move no longer passes. */
export async function moveApproved(a: Approval, byUserId: string | null): Promise<MoveResult> {
  if (a.entityType !== "lab_item" || !a.entityId) throw new UserError("У решения нет эксперимента.");
  const p = a.payload as { to?: Target; decision?: DecisionKind | null; reason?: string | null };
  if (!p.to) throw new UserError("В решении не указан шаг.");
  const now = new Date();
  if (p.to === "result") await syncAuto(a.entityId, now).catch(() => undefined);
  const pre = await db().select().from(L).where(eq(L.id, a.entityId));
  const metricKey = pre[0] ? expData(pre[0]).metric_key : null;
  const fresh = p.to === "running" && metricKey ? (await baselineNow(metricKey, now).catch(() => null)) : null;
  return withTx(async (tx) => {
    const item = await lockItem(tx, a.entityId!);
    const opts: MoveOpts = { reason: p.reason, decision: p.decision ?? null, viaApprovalId: a.id, now };
    const ctx = await buildCtx(tx, item, opts, now);
    const chk = checkTransition(p.to!, ctx);
    if (!chk.ok) throw new UserError(chk.reason, 409);
    const actor: Actor = byUserId ? { kind: "user", id: byUserId } : { kind: "system" };
    const r = await execute(tx, item, p.to!, ctx, actor, opts, now, fresh?.enough ? fresh.value : null);
    return { applied: true, item: r.item, note: r.note };
  });
}

/** Live verdict for the card without writing anything (the page, the board). */
export async function liveVerdict(item: LabItem, now = new Date()) {
  return evaluate(item, now, await measurementsOf(item.id));
}
