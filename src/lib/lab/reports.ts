/**
 * Reports and decisions (`lab_reports`), «Применить решение», «Сохранить знание».
 * The verdict inside a report is the code's (verdict.ts); a model or a person writes only the words around it.
 */
import { and, desc, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { LabItem, LabReport, LabVerdict } from "../db/schema";
import { UserError } from "../crm/errors";
import { createTask } from "../crm/tasks";
import { createPost } from "../posts";
import { setBinding } from "../metrics/index";
import { mutate, type Actor, type Tx } from "../mutate";
import { addRigaDays } from "../time";
import { createExperiment } from "./experiments";
import { expData, lockItem, stepAssignee, userByJob, writeItem } from "./core";
import { evaluate, measurementsOf } from "./measure";
import { labMetric } from "./metrics";
import { CAVEAT_TEMPLATES, DECISION_LABEL, DecisionBody, ReportBody, labCode, type ExperimentData } from "./types";
import type { VerdictResult } from "./verdict";

const R = schema.labReports;

export async function reportsOf(itemId: string): Promise<LabReport[]> {
  return db().select().from(R).where(eq(R.itemId, itemId)).orderBy(desc(R.createdAt), desc(R.version));
}
export async function latestReport(itemId: string, kind: "report" | "decision", status?: LabReport["status"]): Promise<LabReport | null> {
  const [r] = await db().select().from(R).where(and(eq(R.itemId, itemId), eq(R.kind, kind), ...(status ? [eq(R.status, status)] : []))).orderBy(desc(R.version)).limit(1);
  return r ?? null;
}

async function nextVersion(tx: Tx, itemId: string, kind: "report" | "decision"): Promise<number> {
  const [r] = await tx.select({ v: R.version }).from(R).where(and(eq(R.itemId, itemId), eq(R.kind, kind))).orderBy(desc(R.version)).limit(1);
  return (r?.v ?? 0) + 1;
}

/** Template caveats «что могло обмануть»: chosen by code from facts, not invented. */
export function caveatsFor(v: VerdictResult | null, d: ExperimentData, manualRows: boolean, excludedRows: boolean): string[] {
  const out: string[] = [];
  if (!v || v.trust === "low") out.push(CAVEAT_TEMPLATES.small);
  if (d.baseline == null) out.push(CAVEAT_TEMPLATES.no_baseline);
  if (manualRows) out.push(CAVEAT_TEMPLATES.manual);
  if (excludedRows) out.push(CAVEAT_TEMPLATES.excluded);
  out.push(CAVEAT_TEMPLATES.season);
  return out.slice(0, 5);
}

/** What the code can say about the test with no model at all (the default draft). */
export function codeReportBody(item: LabItem, v: VerdictResult | null, caveats: string[]): ReportBody {
  const d = expData(item);
  const metric = labMetric(d.metric_key);
  return {
    tested: `Если ${d.if || "…"}, то ${d.then || "…"}, потому что ${d.because || "…"}. Метрика: ${metric?.label ?? "не выбрана"}. Решение заранее: ${v?.ruleText ?? "не задано"}.`,
    got: v ? `${v.headline}. Было ${v.wasText} → стало ${v.nowText}.` : "Метрика не выбрана: сравнить не с чем.",
    trust: v?.trust ?? "low", caveats,
  };
}

export type ReportInput = { body?: Partial<Pick<ReportBody, "tested" | "got" | "caveats">>; aiRunId?: string | null };

/** Write a draft report (new version). Verdict and trust always come from code, whatever the body says. */
export async function writeReportDraft(tx: Tx, itemId: string, input: ReportInput, actor: Actor, now = new Date()): Promise<LabReport> {
  const item = await lockItem(tx, itemId);
  if (item.kind !== "experiment" || (item.step !== "result" && item.step !== "running")) throw new UserError("Итог пишут, когда тест закончен.");
  const rows = await measurementsOf(item.id);
  const v = await evaluate({ ...item, step: "result" }, now, rows);
  const d = expData(item);
  const base = codeReportBody(item, v, caveatsFor(v, d, rows.some((r) => r.source === "manual"), rows.some((r) => r.excluded)));
  const body = ReportBody.parse({
    tested: input.body?.tested?.trim() || base.tested, got: input.body?.got?.trim() || base.got,
    trust: base.trust, caveats: input.body?.caveats?.length ? input.body.caveats : base.caveats,
  });
  await tx.update(R).set({ status: "rejected" }).where(and(eq(R.itemId, itemId), eq(R.kind, "report"), eq(R.status, "draft")));
  const [row] = await tx.insert(R).values({
    itemId, kind: "report", version: await nextVersion(tx, itemId, "report"), verdict: (v?.verdict ?? "no_data") as LabVerdict, body,
    aiRunId: input.aiRunId ?? null, status: "draft", createdBy: actor.kind === "user" ? actor.id ?? null : null,
  }).returning();
  if (v && v.verdict !== item.verdict) await writeItem(tx, item, { verdict: v.verdict }, actor, { audit: { verdict: [item.verdict, v.verdict] } });
  await mutate(tx, { entityType: "lab_item", entityId: itemId, actor, changes: { отчёт: [null, `версия ${row.version}: ${v?.word ?? "—"}`] }, aiRunId: input.aiRunId ?? null });
  return row;
}

/** Suggestion from the verdict: the button the owner most likely wants. Shown as «предлагаю», never applied by itself. */
export function suggestedDecision(verdict: LabVerdict | null): "scale" | "iterate" | "kill" {
  return verdict === "works" ? "scale" : verdict === "doesnt" ? "kill" : "iterate";
}

export type DecisionInput = { body: DecisionBody; aiRunId?: string | null };

/** A decision draft. «Масштабировать» exists only for the verdict «Работает»; for a model's draft it is turned into «Доработать». */
export async function writeDecisionDraft(tx: Tx, itemId: string, input: DecisionInput, actor: Actor, opts: { coerce?: boolean } = {}): Promise<{ report: LabReport; coerced: boolean }> {
  const item = await lockItem(tx, itemId);
  if (item.kind !== "experiment" || item.step !== "decision") throw new UserError("Решение пишут после принятого итога.");
  let body = DecisionBody.parse(input.body);
  let coerced = false;
  if (body.decision === "scale" && item.verdict !== "works") {
    if (!opts.coerce) throw new UserError(`«${DECISION_LABEL.scale}» можно только при вердикте «Работает». Выберите «${DECISION_LABEL.iterate}» или «${DECISION_LABEL.kill}».`);
    body = { ...body, decision: "iterate" };
    coerced = true;
  }
  await tx.update(R).set({ status: "rejected" }).where(and(eq(R.itemId, itemId), eq(R.kind, "decision"), eq(R.status, "draft")));
  const [row] = await tx.insert(R).values({
    itemId, kind: "decision", version: await nextVersion(tx, itemId, "decision"), verdict: item.verdict, body, aiRunId: input.aiRunId ?? null, status: "draft",
    createdBy: actor.kind === "user" ? actor.id ?? null : null,
  }).returning();
  await mutate(tx, { entityType: "lab_item", entityId: itemId, actor, changes: { решение: [null, DECISION_LABEL[body.decision]] }, aiRunId: input.aiRunId ?? null });
  return { report: row, coerced };
}

// ------------------------------------------------------------------ apply

/** Drafts of materials from the briefs (never published by themselves: a post goes through its own approval). */
export async function createMaterialDrafts(tx: Tx, item: LabItem, actor: Actor): Promise<string[]> {
  const d = expData(item);
  if (!d.content_briefs.length) return [];
  const ids: string[] = [];
  for (const [i, brief] of d.content_briefs.entries()) {
    const key = `lab:${item.id}:brief:${i}`;
    const [ex] = await tx.select({ id: schema.labBindings.entityId }).from(schema.labBindings)
      .where(and(eq(schema.labBindings.labItemId, item.id), eq(schema.labBindings.utmContent, key)));
    if (ex) { ids.push(ex.id); continue; }
    const post = await createPost({ format: "post", brief: `${brief}\n\n(Эксперимент ${labCode(item.number)}: ${item.title})`, business: item.business ?? "polar", autoGenerate: false, userId: actor.kind === "user" ? actor.id ?? null : null, hypothesisId: item.id });
    await setBinding({ entityType: "post", entityId: post.id, labItemId: item.id, variant: d.variants[0] ?? "all", utm: { content: key }, actorId: actor.kind === "user" ? actor.id ?? null : null });
    ids.push(post.id);
  }
  return ids;
}

/** Tasks from `prep_tasks` when the test starts (process 28). Idempotent by ref_key. */
export async function createPrepTasks(tx: Tx, item: LabItem, actor: Actor, now = new Date()): Promise<string[]> {
  const d = expData(item);
  const ids: string[] = [];
  const fallback = await stepAssignee(item);
  for (const [i, t] of d.prep_tasks.entries()) {
    const refKey = `lab:${item.id}:prep:${i}`;
    const [ex] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (ex) { ids.push(ex.id); continue; }
    const row = await createTask(tx, {
      title: t.title, business: item.business, assigneeId: (await userByJob(t.assignee_job, item.business)) ?? fallback, subjectType: "lab_item", subjectId: item.id,
      dueAt: addRigaDays(now, t.due_days ?? 2), refKey, description: `Подготовка к тесту ${labCode(item.number)} «${item.title}».`, labels: ["lab"],
    }, actor);
    ids.push(row.id);
  }
  return ids;
}

/** «Применить решение»: tasks from actions, next hypotheses as new cards, drafts for «Масштабировать». Idempotent. */
export async function applyDecision(tx: Tx, item: LabItem, report: LabReport, actor: Actor, now = new Date()): Promise<{ taskIds: string[]; draftIds: string[]; nextIds: string[] }> {
  const body = DecisionBody.parse(report.body);
  const fallback = await stepAssignee(item);
  const taskIds: string[] = [];
  for (const [i, a] of body.actions.entries()) {
    const refKey = `lab:${item.id}:act:${report.version}:${i}`;
    const [ex] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (ex) { taskIds.push(ex.id); continue; }
    const t = await createTask(tx, {
      title: a.title, business: item.business, assigneeId: (await userByJob(a.assignee_job, item.business)) ?? fallback, subjectType: "lab_item", subjectId: item.id,
      dueAt: addRigaDays(now, a.due_days ?? 3), refKey, description: `Из решения «${DECISION_LABEL[body.decision]}» по ${labCode(item.number)} «${item.title}».`, labels: ["lab"],
    }, actor);
    taskIds.push(t.id);
  }
  const draftIds = body.decision === "scale" ? await createMaterialDrafts(tx, item, actor) : [];
  const nextIds: string[] = [];
  for (const text of body.next_hypotheses) {
    const title = text.trim().slice(0, 120);
    if (!title) continue;
    const [ex] = await tx.select({ id: schema.labItems.id }).from(schema.labItems).where(and(eq(schema.labItems.parentId, item.parentId ?? item.id), eq(schema.labItems.title, title)));
    if (ex) { nextIds.push(ex.id); continue; }
    const next = await createExperiment(tx, {
      title, parentId: item.parentId, business: item.business, ownerId: item.ownerId,
      data: { if: text.trim().slice(0, 600), metric_key: expData(item).metric_key ?? null, follows: item.id }, authoredBy: "human",
    }, actor);
    nextIds.push(next.id);
  }
  return { taskIds, draftIds, nextIds };
}

export function appliedNote(r: { taskIds: string[]; draftIds: string[]; nextIds: string[] }): string {
  const bits: string[] = [];
  if (r.taskIds.length) bits.push(`задач: ${r.taskIds.length}`);
  if (r.draftIds.length) bits.push(`черновиков: ${r.draftIds.length}`);
  if (r.nextIds.length) bits.push(`новых гипотез: ${r.nextIds.length}`);
  return bits.join(", ") || "ничего создавать не нужно";
}

// ------------------------------------------------------------------ knowledge

/** «Сохранить знание»: only a person; one sentence + verdict + link to the experiment. */
export async function saveLearning(tx: Tx, itemId: string, statement: string, actor: Actor): Promise<LabItem> {
  const item = await lockItem(tx, itemId);
  if (actor.kind !== "user") throw new UserError("Знание сохраняет человек: автоматика и ИИ его не пишут.", 403);
  if (item.kind !== "experiment" || item.step !== "closed") throw new UserError("Знание сохраняют после закрытия эксперимента: сначала примите решение.");
  const text = statement.trim().replace(/\s+/g, " ");
  if (text.length < 8) throw new UserError("Напишите вывод одним предложением: что именно мы узнали.");
  const [ex] = await tx.select({ id: schema.labItems.id }).from(schema.labItems).where(and(eq(schema.labItems.kind, "learning"), eq(schema.labItems.parentId, itemId)));
  if (ex) throw new UserError("Знание по этому эксперименту уже сохранено.", 409);
  const [row] = await tx.insert(schema.labItems).values({
    kind: "learning", step: "active", title: text.slice(0, 200), business: item.business, parentId: itemId, ownerId: item.ownerId, createdBy: actor.id ?? null,
    verdict: item.verdict, data: { statement: text.slice(0, 500), verdict: item.verdict, scope: "", experiment_id: itemId, confirmed: 0, refuted: 0 },
  }).returning();
  await mutate(tx, { entityType: "lab_item", entityId: row.id, action: "create", actor, changes: { знание: [null, text.slice(0, 100)], эксперимент: [null, labCode(item.number)] } });
  return row;
}
