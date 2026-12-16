/**
 * 0060 «ИИ-ответ на первое сообщение» (16.12, решение владельца): ИИ понимает заявку и пишет первый ответ клиенту — днём и ночью.
 * Сначала ответы одобряет человек («Черновик на одобрение»), каждая правка и каждое «Не отправлять» записываются, из них
 * выводятся короткие правила («Чему научился ИИ» → «Ответы клиентам»); «Отправлять сам» включается по готовности.
 *
 *   ai_reply_drafts   — черновик первого ответа диалога: текст, что ИИ понял, чего не хватает, режим, статус;
 *   ai_reply_feedback — вердикт человека по черновику: отправлен как есть / лёгкая правка / сильная правка / не отправлять (+ причина).
 */
import { pgTable, uuid, text, jsonb, boolean, real, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const AI_REPLY_MODES = ["off", "approval", "auto"] as const;
/** off — ИИ не пишет первый ответ; approval — черновик ждёт человека (по умолчанию); auto — отправляет сам (с защитами). */
export type AiReplyMode = (typeof AI_REPLY_MODES)[number];

/**
 * pending — ждёт человека; sent — отправлен человеком без правок; edited — отправлен с правками; rejected — «Не отправлять»;
 * auto_sent — отправлен сам (режим «Отправлять сам»); superseded — заменён новым черновиком или ответом человека из диалога.
 */
export type AiReplyDraftStatus = "pending" | "sent" | "edited" | "rejected" | "auto_sent" | "superseded";
/** ai — текст ИИ; template — шаблон (ИИ недоступен или Polar: здоровье — «администратор уточнит»). */
export type AiReplySource = "ai" | "template";

export const aiReplyDrafts = pgTable("ai_reply_drafts", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  conversationId: uuid("conversation_id").notNull(),
  contactId: uuid("contact_id").notNull(),
  /** Заявка (сделка), к которой первый ответ. */
  dealId: uuid("deal_id"),
  /** Последнее сообщение клиента, на которое написан черновик. */
  messageId: uuid("message_id"),
  language: text("language").notNull().default("ru"),
  text: text("text").notNull().default(""),
  /** Что ИИ понял (по-русски, для сотрудника): «римская штора в спальню 2,40×1,60 и тюль до пола». */
  understood: text("understood").notNull().default(""),
  /** Чего не хватает (по-русски): «фото окна», «район». */
  missing: jsonb("missing").$type<string[]>().notNull().default([]),
  source: text("source").$type<AiReplySource>().notNull().default("ai"),
  /** Режим бизнеса в момент черновика. */
  mode: text("mode").$type<AiReplyMode>().notNull().default("approval"),
  status: text("status").$type<AiReplyDraftStatus>().notNull().default("pending"),
  /** Пришло, когда бизнес закрыт: черновик ждёт утра (первый на смене увидит его первым). */
  night: boolean("night").notNull().default(false),
  /** Polar: клиент упоминает здоровье — только человек («администратор уточнит»). */
  healthFlag: boolean("health_flag").notNull().default(false),
  /** Почему «Отправлять сам» не отправил сам (защита): ушло человеку. */
  holdReason: text("hold_reason"),
  approvalId: uuid("approval_id"),
  aiRunId: uuid("ai_run_id"),
  /** Правила и примеры, которые ушли в черновик (для «ИИ учёл»). */
  lessonIds: jsonb("lesson_ids").$type<string[]>().notNull().default([]),
  exampleIds: jsonb("example_ids").$type<string[]>().notNull().default([]),
  sentMessageId: uuid("sent_message_id"),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("ai_reply_drafts_conv_idx").on(t.conversationId, t.createdAt), index("ai_reply_drafts_status_idx").on(t.business, t.status)]);
export type AiReplyDraft = typeof aiReplyDrafts.$inferSelect;

/** sent — как есть; light — лёгкая правка (≤ 20 % текста); heavy — сильная правка или свой ответ; rejected — «Не отправлять». */
export type AiReplyVerdict = "sent" | "light" | "heavy" | "rejected";
export const AI_REPLY_REASONS = ["misunderstood", "tone", "extra", "promise", "other"] as const;
/** Причина «Не отправлять»: неверно понял / тон / лишнее / нельзя обещать / другое. */
export type AiReplyReason = (typeof AI_REPLY_REASONS)[number];

export const aiReplyFeedback = pgTable("ai_reply_feedback", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  draftId: uuid("draft_id").notNull(),
  conversationId: uuid("conversation_id").notNull(),
  verdict: text("verdict").$type<AiReplyVerdict>().notNull(),
  draftText: text("draft_text").notNull().default(""),
  /** Что ушло клиенту (пусто у «Не отправлять»). */
  finalText: text("final_text").notNull().default(""),
  /** Доля изменённого текста 0..1 (0 — без правок). */
  editRatio: real("edit_ratio").notNull().default(0),
  reason: text("reason").$type<AiReplyReason>(),
  reasonText: text("reason_text"),
  /** Сообщение клиента без телефонов, почты и имени — пример для следующих черновиков. */
  clientText: text("client_text").notNull().default(""),
  language: text("language").notNull().default("ru"),
  night: boolean("night").notNull().default(false),
  /** Пример можно показывать модели (нет слов о здоровье, текст не пустой). */
  example: boolean("example").notNull().default(false),
  decidedBy: uuid("decided_by"),
  /** Когда учиться: правка / отказ ставят срок, обучение снимает. */
  learnDueAt: ts("learn_due_at"),
  learnedAt: ts("learned_at"),
  lessonIds: jsonb("lesson_ids").$type<string[]>().notNull().default([]),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("ai_reply_feedback_draft_idx").on(t.draftId), index("ai_reply_feedback_biz_idx").on(t.business, t.createdAt), index("ai_reply_feedback_due_idx").on(t.learnDueAt)]);
export type AiReplyFeedback = typeof aiReplyFeedback.$inferSelect;
