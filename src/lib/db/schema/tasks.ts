/** Tasks: tasks, checklist items, task templates (SPEC §4.3). */
import {
  pgTable, uuid, text, boolean, bigint, smallint, integer, numeric, jsonb, index, uniqueIndex, check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, channelEnum } from "./core";

export const TASK_STATUSES = ["todo", "in_progress", "waiting", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type TaskPriority = (typeof TASK_PRIORITIES)[number];
/** normal · outbox (has a ready text to send by hand) · ai_step (manual AI step, wave 3) · promise (a promise to a client). */
export const TASK_KINDS = ["normal", "outbox", "ai_step", "promise"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export type ReviewState = "requested" | "accepted" | "returned";

export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** Display number `T-214`. */
  number: bigint("number", { mode: "number" }).generatedAlwaysAsIdentity(),
  business: businessEnum("business"),
  title: text("title").notNull(),
  dueAt: ts("due_at"),
  /** Source of truth for completion. Write only through `setTaskStatus()` (src/lib/crm/tasks.ts). */
  status: text("status").$type<TaskStatus>().notNull().default("todo"),
  /** Derived: closed = done or cancelled. Readers keep using it; nobody writes it. */
  done: boolean("done").notNull().generatedAlwaysAs(sql`status in ('done', 'cancelled')`),
  priority: text("priority").$type<TaskPriority>().notNull().default("normal"),
  description: text("description"),
  kind: text("kind").$type<TaskKind>().notNull().default("normal"),
  contactId: uuid("contact_id"),
  dealId: uuid("deal_id"),
  orderId: uuid("order_id"),
  assigneeId: uuid("assignee_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  /** Set by setTaskStatus() when the task is closed (done or cancelled). */
  doneAt: ts("done_at"),
  /** Subtasks (one level in the UI). */
  parentId: uuid("parent_id"),
  /** What the task is about beyond contact/deal/order: booking, lab item, post, campaign, comment, ai_run. */
  subjectType: text("subject_type"),
  subjectId: text("subject_id"),
  needsReview: boolean("needs_review").notNull().default(false),
  reviewState: text("review_state").$type<ReviewState>(),
  blockedReason: text("blocked_reason"),
  remindAt: ts("remind_at"),
  templateKey: text("template_key"),
  /** Close-of-day result, ai_step form, etc. */
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  labels: text("labels").array().notNull().default(sql`'{}'::text[]`),
  /** Ready-to-send text: a task with a draft is an item of the "К отправке" list (kind = 'outbox'). */
  draft: text("draft"),
  channel: channelEnum("channel"),
  /** Idempotency key for automatically created tasks. */
  refKey: text("ref_key"),
  /** «В архив» (bulk action, wave 1A): hidden from every list, restorable with «Отменить». */
  archivedAt: ts("archived_at"),
  /**
   * 0025 (S4, уровень 4): автоотправка текста `draft` запланирована на этот момент; до него «Отменить» в журнале оставляет
   * задачу в «Отправить вручную». null — не запланирована (ручная отправка или уже ушло).
   */
  sendAfter: ts("send_after"),
}, (t) => [
  index("tasks_send_after_idx").on(t.sendAfter).where(sql`${t.sendAfter} is not null`),
  index("tasks_due_idx").on(t.done, t.dueAt),
  uniqueIndex("tasks_ref_key_idx").on(t.refKey).where(sql`${t.refKey} is not null`),
  uniqueIndex("tasks_number_idx").on(t.number),
  index("tasks_assignee_status_idx").on(t.assigneeId, t.status, t.dueAt),
  index("tasks_created_by_idx").on(t.createdBy, t.status),
  index("tasks_subject_idx").on(t.subjectType, t.subjectId),
  index("tasks_parent_idx").on(t.parentId),
  index("tasks_contact_idx").on(t.contactId),
  index("tasks_deal_idx").on(t.dealId),
  check("tasks_status_check", sql`${t.status} in ('todo', 'in_progress', 'waiting', 'done', 'cancelled')`),
]);

export const CHECKLIST_VALUE_TYPES = ["check", "number", "text", "photo"] as const;
export type ChecklistValueType = (typeof CHECKLIST_VALUE_TYPES)[number];

/** Typed checklist items. A `photo` item is done when an attachment points to it (attachments.checklist_item_id). */
export const taskChecklistItems = pgTable("task_checklist_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  taskId: uuid("task_id").notNull(),
  idx: smallint("idx").notNull().default(0),
  text: text("text").notNull(),
  valueType: text("value_type").$type<ChecklistValueType>().notNull().default("check"),
  required: boolean("required").notNull().default(false),
  /** e.g. `water.temp.tub1`: number items feed metrics (wave 3). */
  metricKey: text("metric_key"),
  min: numeric("min"),
  max: numeric("max"),
  value: jsonb("value").$type<unknown>(),
  doneAt: ts("done_at"),
  doneBy: uuid("done_by"),
  assigneeId: uuid("assignee_id"),
  dueAt: ts("due_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("checklist_task_idx").on(t.taskId, t.idx),
  index("checklist_metric_idx").on(t.metricKey, t.doneAt),
  check("checklist_value_type_check", sql`${t.valueType} in ('check', 'number', 'text', 'photo')`),
]);

export type TemplateItem = {
  text: string; valueType: ChecklistValueType; required?: boolean; metricKey?: string; min?: number; max?: number;
  assigneeJob?: string; dueOffsetMin?: number;
};
export type TemplateSubtask = { title: string; assigneeJob?: string; dueOffsetDays?: number };

/** Repeating processes as a set of items (SPEC §3.6). */
export const taskTemplates = pgTable("task_templates", {
  key: text("key").primaryKey(),
  business: businessEnum("business"),
  title: text("title").notNull(),
  defaultAssigneeJob: text("default_assignee_job"),
  dueOffsetMin: integer("due_offset_min"),
  needsReview: boolean("needs_review").notNull().default(false),
  items: jsonb("items").$type<TemplateItem[]>().notNull().default([]),
  subtasks: jsonb("subtasks").$type<TemplateSubtask[]>().notNull().default([]),
  active: boolean("active").notNull().default(true),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by"),
});
