/**
 * «Передать исполнителю» (03-spec §3.2, §4.3): карточка «Сделайте сами» (или сбой интеграции) становится задачей исполнителю
 * с готовой инструкцией: что сделать, где нажать, зачем и как отчитаться. Один путь для ленты «Сегодня» и для рекламы.
 *
 * Для карточки решения заодно передаём само решение исполнителю (`handOverApproval`): оно уходит из ленты владельца в его ленту,
 * а «Сделано» исполнителя закрывает его. Никаких фальшивых «Нет»: ИИ не учится на передаче как на отказе.
 * Повторное нажатие ничего не дублирует: задача одна на решение (`refKey` = `handoff:<id решения>`).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, Task } from "../db/schema";
import type { Session } from "../auth";
import { handOverApproval, assertMayHandle } from "../approvals";
import { deliverMany } from "../notify";
import { userActor, withTx } from "../mutate";
import { createTask, createTaskOnce } from "./tasks";
import { UserError } from "./errors";
import { resolveExecutor } from "./executor";

export type HandoffInput = {
  /** Решение «Сделайте сами» из ленты. */
  approvalId?: string;
  /** Без решения (плашка сбоя, шаг настройки): заголовок и инструкция пишет вызывающий. */
  title?: string;
  instruction?: string;
  href?: string;
  business?: Business | null;
  /** Стабильный ключ, чтобы повторное нажатие не создавало вторую задачу (без решения). */
  key?: string;
};

export type HandoffResult = { taskId: string; taskNumber: number; executorId: string; executorName: string; already: boolean; approvalId: string | null };

const NO_EXECUTOR = "Исполнитель не назначен. Выберите его в «Настройки → Команда».";

/** Text of the task: what to do, where, why, how to report back. Pure (tested). */
export function handoffText(p: { title: string; summary?: string | null; why?: string | null; href?: string | null; rows?: [string, string][]; approvalId?: string | null }): string {
  const lines: string[] = [];
  if (p.summary?.trim()) lines.push(`Что сделать: ${p.summary.trim()}`);
  else lines.push(`Что сделать: ${p.title.trim()}`);
  if (p.href) lines.push(`Где: ${p.href}`);
  if (p.rows?.length) lines.push(p.rows.map(([k, v]) => `${k}: ${v}`).join("; "));
  if (p.why?.trim()) lines.push(`Почему: ${p.why.trim()}`);
  lines.push(p.approvalId
    ? `Когда сделаете, откройте «Сегодня» и нажмите «Сделано» на этой карточке: /decisions?open=${p.approvalId}. Потом закройте задачу.`
    : "Когда сделаете, закройте задачу.");
  return lines.join("\n");
}

const manualHref = (preview: unknown): string | null => {
  const h = (preview as { manualHref?: unknown } | null)?.manualHref;
  return typeof h === "string" && /^https?:\/\//.test(h) ? h : null;
};
const previewRows = (preview: unknown): [string, string][] => {
  const r = (preview as { rows?: unknown } | null)?.rows;
  return Array.isArray(r) ? r.filter((x): x is [string, string] => Array.isArray(x) && typeof x[0] === "string" && typeof x[1] === "string").slice(0, 6) : [];
};

async function existing(refKey: string): Promise<Task | null> {
  const [t] = await db().select().from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
  return t ?? null;
}

export async function handoffToExecutor(session: Pick<Session, "userId" | "role" | "name">, input: HandoffInput): Promise<HandoffResult> {
  const executor = await resolveExecutor();
  if (!executor) throw new UserError(NO_EXECUTOR, 409, { href: "/settings/team" });
  if (executor.id === session.userId) throw new UserError("Вы и есть исполнитель: сделайте шаг сами и нажмите «Сделано».", 409);
  const actor = userActor(session.userId);

  if (input.approvalId) {
    const A = schema.approvals;
    const [a] = await db().select().from(A).where(eq(A.id, input.approvalId));
    if (!a) throw new UserError("Решение не найдено: возможно, его уже убрали.", 409);
    const refKey = `handoff:${a.id}`;
    const prior = await existing(refKey);
    if (prior && a.assigneeUserId === executor.id) return { taskId: prior.id, taskNumber: prior.number, executorId: executor.id, executorName: executor.name, already: true, approvalId: a.id };
    if (a.status !== "pending") throw new UserError("Это решение уже закрыто: передавать нечего.", 409);
    await assertMayHandle(a, session.userId);
    const href = manualHref(a.preview);
    const description = handoffText({ title: a.title, summary: a.summary, why: a.why, href, rows: previewRows(a.preview), approvalId: a.id });
    const out = await withTx(async (tx) => {
      const task = (await createTaskOnce(tx, {
        refKey, title: a.title, description, assigneeId: executor.id, business: a.business, dueAt: a.expiresAt ?? null,
        priority: a.risk === "high" ? "high" : "normal", subjectType: "approval", subjectId: a.id, data: { handoff: true, approvalId: a.id, href },
      }, actor)) ?? (await existing(refKey))!;
      const moved = await handOverApproval(tx, a.id, executor.id, actor);
      return { task, notificationIds: moved.notificationIds };
    });
    await deliverMany(out.notificationIds);
    return { taskId: out.task.id, taskNumber: out.task.number, executorId: executor.id, executorName: executor.name, already: false, approvalId: a.id };
  }

  const title = input.title?.trim();
  if (!title) throw new UserError("Напишите, что передать исполнителю.");
  const refKey = input.key ? `handoff:${input.key}` : null;
  if (refKey) {
    const prior = await existing(refKey);
    if (prior) return { taskId: prior.id, taskNumber: prior.number, executorId: executor.id, executorName: executor.name, already: true, approvalId: null };
  }
  const description = handoffText({ title, summary: input.instruction, href: input.href });
  const base = { title, description, assigneeId: executor.id, business: input.business ?? null, data: { handoff: true, href: input.href ?? null } };
  const task = await withTx((tx) => (refKey ? createTaskOnce(tx, { ...base, refKey }, actor) : createTask(tx, base, actor)));
  const t = task ?? (await existing(refKey!))!;
  return { taskId: t.id, taskNumber: t.number, executorId: executor.id, executorName: executor.name, already: !task && !!refKey, approvalId: null };
}

/** Is a task a handoff (for a badge «Передано вам»)? */
export const isHandoffTask = (t: Pick<Task, "data">): boolean => (t.data as { handoff?: unknown } | null)?.handoff === true;

