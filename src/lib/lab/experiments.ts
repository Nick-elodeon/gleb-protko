/**
 * Ideas and experiments: create, edit, merge, reject, cancel. Moves between steps are in flow.ts.
 * Services take the caller's transaction and an actor; permission checks are the callers' (`assertWrite`).
 */
import { eq, inArray } from "drizzle-orm";
import { schema } from "../db";
import type { Business, LabItem } from "../db/schema";
import { UserError } from "../crm/errors";
import type { Actor, Tx } from "../mutate";
import { mutate } from "../mutate";
import { setTaskStatus } from "../crm/tasks";
import { and } from "drizzle-orm";
import { emitLab, expData, itemVersion, L, lockItem, rawData, writeItem } from "./core";
import { baselineNow, labMetric } from "./metrics";
import { checkIdeaMove } from "./transitions";
import { ExperimentData, IdeaData, labCode } from "./types";

const clip = (s: string, n: number) => s.trim().replace(/\s+/g, " ").slice(0, n);

// ------------------------------------------------------------------ ideas

export type NewIdea = { title: string; body?: string; business?: Business | null; ownerId?: string | null; sourceKind?: IdeaData["source_kind"]; sourceRef?: string | null };

/** An idea is a card with a title only (bench-lab-ai §3.3). */
export async function createIdea(tx: Tx, input: NewIdea, actor: Actor): Promise<LabItem> {
  const title = clip(input.title, 200);
  if (!title) throw new UserError("Напишите идею одной строкой.");
  const data: IdeaData = { body: (input.body ?? "").slice(0, 4000), source_kind: input.sourceKind ?? "human", source_ref: input.sourceRef ?? null };
  const [row] = await tx.insert(L).values({
    kind: "idea", step: "new", title, business: input.business ?? null, ownerId: input.ownerId ?? null,
    data, createdBy: actor.kind === "user" ? actor.id ?? null : null,
  }).returning();
  await mutate(tx, { entityType: "lab_item", entityId: row.id, action: "create", actor, changes: { title: [null, row.title], kind: [null, "idea"] } });
  await emitLab(tx, "lab.idea.created", row, { itemId: row.id, source: data.source_kind }, actor, `lab.idea.created:${row.id}`);
  return row;
}

/** «Идея: сделать …» from the bot or the one-line field. */
export function stripIdeaPrefix(text: string): string {
  return text.replace(/^\s*(идея|ideja|idea)\s*[:\-–—]\s*/i, "").trim();
}

export async function patchIdea(tx: Tx, id: string, patch: { title?: string; body?: string; business?: Business | null; ownerId?: string | null }, actor: Actor, expectedVersion?: number): Promise<LabItem> {
  const cur = await lockItem(tx, id);
  if (cur.kind !== "idea") throw new UserError("Это не идея: она уже стала экспериментом.");
  if (cur.step === "merged" || cur.step === "rejected") throw new UserError("Эта идея слита или отклонена: правка не нужна.");
  const data = { ...rawData(cur), ...(patch.body !== undefined ? { body: patch.body.slice(0, 4000) } : {}) };
  const next = {
    ...(patch.title !== undefined ? { title: clip(patch.title, 200) || cur.title } : {}),
    ...(patch.business !== undefined ? { business: patch.business } : {}),
    ...(patch.ownerId !== undefined ? { ownerId: patch.ownerId } : {}),
    data,
  };
  const audit: Record<string, [unknown, unknown]> = {};
  if (next.title !== undefined && next.title !== cur.title) audit.title = [cur.title, next.title];
  if (patch.body !== undefined && patch.body !== (rawData(cur).body ?? "")) audit.body = [rawData(cur).body ?? "", patch.body];
  if (patch.business !== undefined && patch.business !== cur.business) audit.business = [cur.business, patch.business];
  if (patch.ownerId !== undefined && patch.ownerId !== cur.ownerId) audit.ownerId = [cur.ownerId, patch.ownerId];
  return writeItem(tx, cur, next, actor, { expectedVersion, audit });
}

export async function mergeIdea(tx: Tx, id: string, intoId: string, actor: Actor): Promise<LabItem> {
  if (id === intoId) throw new UserError("Идею нельзя слить с самой собой.");
  const cur = await lockItem(tx, id);
  const into = await lockItem(tx, intoId);
  const chk = checkIdeaMove(cur.step, "merged");
  if (cur.kind !== "idea" || !chk.ok) throw new UserError(chk.ok ? "Сливать можно только идеи." : chk.reason);
  if (into.kind !== "idea" || into.step === "merged" || into.step === "rejected") throw new UserError("Слить можно только с живой идеей.");
  // keep what the merged idea said: its text goes under the target's
  const body = [String(rawData(into).body ?? ""), `— из «${cur.title}»${rawData(cur).body ? `: ${rawData(cur).body}` : ""}`].filter(Boolean).join("\n");
  await writeItem(tx, into, { data: { ...rawData(into), body: body.slice(0, 4000) } }, actor, { audit: { body: [rawData(into).body ?? "", body.slice(0, 4000)] } });
  return writeItem(tx, cur, { step: "merged", data: { ...rawData(cur), merged_into: into.id } }, actor, { action: "status", audit: { step: [cur.step, "merged"], merged_into: [null, labCode(into.number)] } });
}

export async function rejectIdea(tx: Tx, id: string, reason: string, actor: Actor): Promise<LabItem> {
  const cur = await lockItem(tx, id);
  const chk = checkIdeaMove(cur.step, "rejected", reason);
  if (cur.kind !== "idea" || !chk.ok) throw new UserError(chk.ok ? "Отклонять можно только идеи." : chk.reason);
  return writeItem(tx, cur, { step: "rejected", data: { ...rawData(cur), reject_reason: clip(reason, 500) } }, actor, { action: "status", audit: { step: [cur.step, "rejected"], reject_reason: [null, clip(reason, 500)] } });
}

// ------------------------------------------------------------------ experiments

export type NewExperiment = {
  title: string; parentId?: string | null; business?: Business | null; ownerId?: string | null;
  data?: Partial<ExperimentData>; authoredBy?: "human" | "ai";
};

/** A new experiment starts at the step «Гипотеза». The baseline («было») is read from metric_daily, never typed by a model. */
export async function createExperiment(tx: Tx, input: NewExperiment, actor: Actor): Promise<LabItem> {
  const title = clip(input.title, 200);
  if (!title) throw new UserError("Дайте гипотезе короткое название.");
  const data = ExperimentData.parse({ ...(input.data ?? {}), authored_by: input.authoredBy ?? "human" });
  await fillDerived(data, input.business ?? null);
  const [row] = await tx.insert(L).values({
    kind: "experiment", step: "hypothesis", title, parentId: input.parentId ?? null, business: input.business ?? null,
    ownerId: input.ownerId ?? null, data, createdBy: actor.kind === "user" ? actor.id ?? null : null,
  }).returning();
  await mutate(tx, { entityType: "lab_item", entityId: row.id, action: "create", actor, changes: { title: [null, row.title], kind: [null, "experiment"], step: [null, "hypothesis"] } });
  if (input.parentId) {
    const [idea] = await tx.select().from(L).where(eq(L.id, input.parentId)).for("update");
    if (idea && idea.kind === "idea" && idea.step === "new") await writeItem(tx, idea, { step: "triaged" }, actor, { action: "status", audit: { step: ["new", "triaged"] } });
  }
  return row;
}

/** Fill what code knows: baseline from metric_daily, target from the success rule. Mutates `data`. */
async function fillDerived(data: ExperimentData, business: Business | null): Promise<void> {
  const m = labMetric(data.metric_key);
  if (data.metric_key && !m) data.metric_key = null;
  if (m && data.baseline == null) {
    const b = await baselineNow(m.key).catch(() => null);
    if (b?.enough) data.baseline = b.value;
  }
  if (data.success_rule && data.target == null) data.target = data.success_rule.value;
  void business;
}

/** Fields that are the «решение заранее»: frozen when the test starts, so nobody moves the goalposts. */
const FROZEN_AFTER_LAUNCH = ["if", "then", "because", "metric_key", "baseline", "target", "success_rule", "stop_rule", "duration_days", "budget_cents", "touches_price", "variants"] as const;
const LABEL: Record<string, string> = {
  if: "Если", then: "То", because: "Потому что", metric_key: "Метрика", baseline: "Было", target: "Цель", success_rule: "Успех", stop_rule: "Убираем",
  duration_days: "Срок, дн", budget_cents: "Бюджет", touches_price: "Цена/оффер", variants: "Варианты", channel: "Канал", audience: "Аудитория",
  prep_tasks: "Задачи подготовки", content_briefs: "Материалы", risks: "Риски",
};
export const dataFieldLabel = (k: string) => LABEL[k] ?? k;

export type ExperimentPatch = { title?: string; business?: Business | null; ownerId?: string | null; data?: Record<string, unknown> };

export async function patchExperiment(tx: Tx, id: string, patch: ExperimentPatch, actor: Actor, expectedVersion?: number): Promise<LabItem> {
  const cur = await lockItem(tx, id);
  if (cur.kind !== "experiment") throw new UserError("Это не эксперимент.");
  if (cur.step === "closed" || cur.step === "cancelled") throw new UserError("Эксперимент закрыт: карточка только для чтения.");
  const have = expData(cur);
  const next: Record<string, unknown> = { ...have };
  const audit: Record<string, [unknown, unknown]> = {};
  const shape = ExperimentData.shape as Record<string, { safeParse: (v: unknown) => { success: boolean; data?: unknown; error?: { issues: { message: string }[] } } }>;
  const locked = cur.step !== "hypothesis" && cur.step !== "plan";
  for (const [k, raw] of Object.entries(patch.data ?? {})) {
    if (!(k in shape) || ["applied", "legacy", "early_reason", "cancel_reason", "authored_by"].includes(k)) throw new UserError(`Поле «${dataFieldLabel(k)}» здесь не правится.`);
    if (locked && (FROZEN_AFTER_LAUNCH as readonly string[]).includes(k) && JSON.stringify(raw) !== JSON.stringify((have as Record<string, unknown>)[k] ?? null)) {
      throw new UserError(`«${dataFieldLabel(k)}» задано до запуска и не меняется: иначе результат можно подогнать. Если условия поменялись, отмените эксперимент и заведите новый.`);
    }
    const r = shape[k].safeParse(raw);
    if (!r.success) throw new UserError(`Проверьте поле «${dataFieldLabel(k)}»: ${r.error?.issues[0]?.message ?? "неверное значение"}.`, 422);
    if (JSON.stringify(r.data) !== JSON.stringify((have as Record<string, unknown>)[k] ?? null)) audit[k] = [(have as Record<string, unknown>)[k] ?? null, r.data];
    next[k] = r.data;
  }
  const data = ExperimentData.parse(next);
  if (patch.data && ("metric_key" in patch.data) && patch.data.metric_key !== have.metric_key) data.baseline = null;
  await fillDerived(data, patch.business ?? cur.business);
  if (data.baseline !== have.baseline && !("baseline" in audit)) audit.baseline = [have.baseline ?? null, data.baseline ?? null];
  const row: Partial<typeof L.$inferInsert> = { data };
  if (patch.title !== undefined && clip(patch.title, 200) && clip(patch.title, 200) !== cur.title) { row.title = clip(patch.title, 200); audit.title = [cur.title, row.title]; }
  if (patch.business !== undefined && patch.business !== cur.business) { row.business = patch.business; audit.business = [cur.business, patch.business]; }
  if (patch.ownerId !== undefined && patch.ownerId !== cur.ownerId) { row.ownerId = patch.ownerId; audit.ownerId = [cur.ownerId, patch.ownerId]; }
  if (!Object.keys(audit).length) return cur;
  return writeItem(tx, cur, row, actor, { expectedVersion, audit });
}

/** Fingerprint exposed for approval specs. */
export { itemVersion };

// ------------------------------------------------------------------ cancel

/** Any open experiment → cancelled, with a reason. Closes its manual steps and withdraws its pending approvals. */
export async function cancelExperiment(tx: Tx, id: string, reason: string, actor: Actor): Promise<LabItem> {
  const cur = await lockItem(tx, id);
  if (cur.kind !== "experiment") throw new UserError("Отменять можно эксперименты; идею отклоняют.");
  if (cur.step === "closed" || cur.step === "cancelled") throw new UserError(`Эксперимент уже ${cur.step === "closed" ? "закрыт" : "отменён"}.`);
  if (clip(reason, 500).length < 3) throw new UserError("Укажите причину отмены: она попадёт в историю и в знания.");
  const data = { ...rawData(cur), cancel_reason: clip(reason, 500) };
  const row = await writeItem(tx, cur, { step: "cancelled", data }, actor, { action: "status", audit: { step: [cur.step, "cancelled"], cancel_reason: [null, clip(reason, 500)] } });
  const A = schema.approvals;
  const pend = await tx.select({ id: A.id }).from(A).where(and(eq(A.entityType, "lab_item"), eq(A.entityId, id), eq(A.status, "pending")));
  if (pend.length) {
    await tx.update(A).set({ status: "cancelled", closedReason: "Эксперимент отменён", decidedAt: new Date(), decidedVia: "system" }).where(inArray(A.id, pend.map((p) => p.id)));
  }
  const steps = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.subjectType, "lab_item"), eq(schema.tasks.subjectId, id), eq(schema.tasks.kind, "ai_step")));
  for (const t of steps) await setTaskStatus(tx, t.id, "cancelled", actor, { onlyIfOpen: true });
  return row;
}
