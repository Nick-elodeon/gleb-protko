/** Shared server helpers of the task API and pages (package 1A). */
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Task } from "@/lib/db/schema";
import type { Session } from "@/lib/auth";
import { assertCan, can, scopeQuery } from "@/lib/auth/can";
import { HttpError } from "@/lib/auth";
import { isUuid } from "@/lib/http";
import { NotFound } from "@/lib/crm/errors";
import { loadChecklist, type ChecklistItemView } from "@/lib/crm/tasks";
import { subscribersOf } from "@/lib/activity/subscriptions";
import { aiStepOf, aiReady, type AiStepData } from "@/lib/ai";
import { isStaleReason, stepReasonText } from "@/lib/ai/step-reason";

const NOT_FOUND = "Задача не найдена: возможно, её уже удалили. Обновите страницу.";

/** `/tasks/214`, `T-214`, or a uuid → uuid. */
export async function resolveTaskId(raw: string | null | undefined): Promise<string> {
  const v = decodeURIComponent(raw ?? "").trim();
  if (isUuid(v)) return v;
  const m = /^(?:t-?)?(\d{1,12})$/i.exec(v);
  if (!m) throw new HttpError(400, "Неверная ссылка на задачу. Вернитесь к списку и откройте её заново.");
  const [row] = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.number, Number(m[1])));
  if (!row) throw new NotFound(NOT_FOUND);
  return row.id;
}

export const taskResource = (t: Pick<Task, "business" | "assigneeId" | "createdBy">) =>
  ({ type: "task", business: t.business, ownerIds: { assigneeId: t.assigneeId, createdBy: t.createdBy } });

export async function loadTask(id: string): Promise<Task> {
  const [t] = await db().select().from(schema.tasks).where(eq(schema.tasks.id, id));
  if (!t) throw new NotFound(NOT_FOUND);
  return t;
}

/** Load + `entity.write` check (staff: only own tasks). */
export async function loadForWrite(s: Session, id: string): Promise<Task> {
  const t = await loadTask(id);
  assertCan(s, "entity.write", taskResource(t), "Эту задачу может менять только исполнитель, постановщик или менеджер.");
  return t;
}
export async function loadForRead(s: Session, id: string): Promise<Task> {
  const t = await loadTask(id);
  if (!can(s, "entity.read", taskResource(t))) throw new NotFound(NOT_FOUND);
  return t;
}

export type TeamUser = { id: string; name: string; job: string; role: string; businesses: string[] };
export async function teamUsers(): Promise<TeamUser[]> {
  const u = schema.users;
  const rows = await db().select({ id: u.id, name: u.name, job: u.job, role: u.role, businesses: u.businesses }).from(u).where(eq(u.active, true)).orderBy(asc(u.name));
  return rows.map((r) => ({ ...r, name: r.name || "Без имени", businesses: r.businesses as string[] }));
}

export type LinkChip = { type: string; id: string; label: string; href: string; gone?: boolean };
export type TaskCard = {
  task: Task;
  checklist: ChecklistItemView[];
  subtasks: Pick<Task, "id" | "number" | "title" | "status" | "assigneeId" | "dueAt">[];
  parent: Pick<Task, "id" | "number" | "title"> | null;
  links: LinkChip[];
  watchers: string[];
  source: { kind: "rule" | "telegram" | "comment" | "template" | "user" | "system"; text: string; href?: string };
  outbox: { name: string | null; phone: string | null; email: string | null } | null;
  canWrite: boolean;
  isReviewer: boolean;
  /** Wave 3 (3A): the manual step of an AI process (`kind='ai_step'`) — rendered by `HumanStep` instead of the description. */
  aiStep: { step: AiStepData; assigneeName: string | null; aiAvailable: boolean } | null;
};

const RULE_NAMES: Record<string, string> = {
  new_lead: "Новая заявка", no_show: "Не пришёл", quote_followup: "Напомнить о КП", debt: "Напомнить о долге",
};

export async function taskCard(s: Session, id: string): Promise<TaskCard> {
  let task = await loadForRead(s, id);
  const t = schema.tasks;
  const [checklist, subtasks, parentRows, watchers] = await Promise.all([
    loadChecklist(db(), id),
    db().select({ id: t.id, number: t.number, title: t.title, status: t.status, assigneeId: t.assigneeId, dueAt: t.dueAt }).from(t)
      .where(and(eq(t.parentId, id), isNull(t.archivedAt))).orderBy(asc(t.createdAt)),
    task.parentId ? db().select({ id: t.id, number: t.number, title: t.title }).from(t).where(eq(t.id, task.parentId)) : Promise.resolve([]),
    subscribersOf({ type: "task", id }),
  ]);
  const links: LinkChip[] = [];
  let outbox: TaskCard["outbox"] = null;
  if (task.contactId) {
    const [c] = await db().select({ name: schema.contacts.name, phone: schema.contacts.phone, email: schema.contacts.email }).from(schema.contacts).where(eq(schema.contacts.id, task.contactId));
    links.push({ type: "contact", id: task.contactId, label: c?.name ?? "Клиент", href: `/crm/contacts/${task.contactId}`, gone: !c });
    if (task.kind === "outbox") outbox = { name: c?.name ?? null, phone: c?.phone ?? null, email: c?.email ?? null };
  } else if (task.kind === "outbox") outbox = { name: null, phone: null, email: null };
  if (task.orderId) {
    const [o] = await db().select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, task.orderId));
    links.push({ type: "order", id: task.orderId, label: o ? `Заказ №${o.number}` : "Заказ", href: `/orders/${task.orderId}`, gone: !o });
  }
  if (task.dealId) {
    const [d] = await db().select({ title: schema.deals.title }).from(schema.deals).where(eq(schema.deals.id, task.dealId));
    links.push({ type: "deal", id: task.dealId, label: d ? `Сделка: ${d.title}` : "Сделка", href: `/crm/deals/${task.dealId}`, gone: !d });
  }
  let source: TaskCard["source"] = task.createdBy ? { kind: "user", text: "" } : { kind: "system", text: "Создано автоматически" };
  if (task.subjectType === "comment" && task.subjectId) {
    const [c] = isUuid(task.subjectId) ? await db().select().from(schema.comments).where(eq(schema.comments.id, task.subjectId)) : [];
    if (c) {
      let href = `/tasks?open=${task.number}`;
      if (c.entityType === "task") {
        const [st] = isUuid(c.entityId) ? await db().select({ number: t.number }).from(t).where(eq(t.id, c.entityId)) : [];
        if (st) href = `/tasks/${st.number}#comment-${c.id}`;
      } else if (c.entityType === "order") href = `/orders/${c.entityId}#comment-${c.id}`;
      else if (c.entityType === "deal") href = `/crm/deals/${c.entityId}#comment-${c.id}`;
      else if (c.entityType === "contact") href = `/crm/contacts/${c.entityId}#comment-${c.id}`;
      links.push({ type: "comment", id: c.id, label: `Комментарий: «${c.body.slice(0, 40)}${c.body.length > 40 ? "…" : ""}»`, href });
      source = { kind: "comment", text: "Из комментария", href };
    } else links.push({ type: "comment", id: task.subjectId, label: "Комментарий", href: "#", gone: true });
  } else if (task.subjectType === "lab_item" && task.subjectId) {
    links.push({ type: "lab_item", id: task.subjectId, label: "Эксперимент в лаборатории", href: `/lab/${task.subjectId}` });
  } else if (task.subjectType && task.subjectId) {
    links.push({ type: task.subjectType, id: task.subjectId, label: task.subjectType, href: "#" });
  }
  if (task.refKey?.startsWith("rule:")) {
    const key = task.refKey.split(":")[1] ?? "";
    source = { kind: "rule", text: `Правилом «${RULE_NAMES[key] ?? key}»`, href: "/autopilot" };
  } else if (task.refKey?.startsWith("tg:") || (task.data as { source?: string })?.source === "telegram") {
    source = { kind: "telegram", text: "Из Telegram" };
  } else if (task.templateKey && source.kind === "user") source = { kind: "template", text: `По шаблону ${task.templateKey}` };
  let aiStep: TaskCard["aiStep"] = null;
  const step = aiStepOf(task);
  if (step) {
    const [u] = task.assigneeId ? await db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, task.assigneeId)) : [];
    const aiAvailable = await aiReady();
    aiStep = { step, assigneeName: u?.name ?? null, aiAvailable };
    // the reason was written when the step was made; show it by the current state (a stale «ИИ не подключён» once the key is there)
    if (isStaleReason(step.reason, aiAvailable) && (!task.description || task.description === step.reasonText)) task = { ...task, description: stepReasonText(step.reason, step.reasonText, aiAvailable) };
  }
  return {
    task, checklist, subtasks, parent: parentRows[0] ?? null, links, watchers, source, outbox,
    canWrite: can(s, "entity.write", taskResource(task)),
    isReviewer: task.createdBy ? task.createdBy === s.userId : s.role === "owner",
    aiStep,
  };
}

/** Task scope for lists: the business switcher + `scopeQuery` (staff: own only). */
export function taskScope(s: Session, biz?: string[]) {
  const t = schema.tasks;
  const bizCond = biz && biz.length < 2 ? sql`(${t.business} is null or ${t.business} in ${biz})` : undefined;
  return and(bizCond, scopeQuery(s, "task"));
}

/** Ids the session may write, out of `ids` (bulk). */
export async function writableIds(s: Session, ids: string[]): Promise<Task[]> {
  if (!ids.length) return [];
  const rows = await db().select().from(schema.tasks).where(inArray(schema.tasks.id, ids));
  return rows.filter((t) => can(s, "entity.write", taskResource(t)));
}
