/** Discussion, files, history: assets (media and attachments), comments, attachments, audit log, subscriptions, notifications. */
import {
  pgTable, uuid, text, integer, jsonb, index, uniqueIndex, real, boolean, bigserial, primaryKey,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { assetKindEnum } from "./core";

export const assets = pgTable("assets", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: assetKindEnum("kind").notNull(),
  storageKey: text("storage_key").notNull(),
  mime: text("mime").notNull(),
  bytes: integer("bytes").notNull().default(0),
  width: integer("width"),
  height: integer("height"),
  durationSec: real("duration_sec"),
  source: text("source").notNull().default("web"), // web | telegram | render | system
  originalName: text("original_name"),
  transcript: text("transcript"),
  /** Why no transcript was made on purpose (`no_audio`: a video without a sound track): the queue does not try this asset again. */
  transcriptSkip: text("transcript_skip"),
  /** AI description of the image (used to pick templates and write copy). */
  description: text("description"),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  /** public — Instagram content (served by /api/files); private — attachments (`att/…`, only /api/attachments with can()) and
   *  raw pool materials (`pool/…`, only /api/pool/[id] with can(pool.read)). */
  visibility: text("visibility").$type<"public" | "private">().notNull().default("public"),
  sha256: text("sha256"),
  /** Data class C0–C4 (SPEC §9.2). */
  dataClass: text("data_class").notNull().default("C2"),
  thumbKey: text("thumb_key"),
  deletedAt: ts("deleted_at"),
  /** The stored file is gone (owner 12.12: five pool originals lost on 09.12 by the old dropWorkingCopy bug): set by the check of a build,
   *  of the original's download or of `scripts/pool-originals.ts`; cleared when the file is back (recovered from Telegram, sent again).
   *  Lists read this mark — storage is never probed on every render. */
  originalMissingAt: ts("original_missing_at"),
}, (t) => [index("assets_created_idx").on(t.createdAt), index("assets_sha256_idx").on(t.sha256)]);

/**
 * Timed words of an asset's speech from our own whisper.cpp (the SAME engine the montage uses): recognised once in the background
 * (queue `transcribe-asset`) or by the first montage that needed it, then reused. One row per asset; a row of another language or engine
 * is not reused (re-recognised). `words` = raw recognition before the montage fits them to the sound / corrects them.
 */
export const assetSpeech = pgTable("asset_speech", {
  assetId: uuid("asset_id").primaryKey().references(() => assets.id, { onDelete: "cascade" }),
  language: text("language").notNull(),
  /** `whisper.cpp:<model file>` — words of another model are recognised again */
  engine: text("engine").notNull(),
  words: jsonb("words").$type<{ text: string; start: number; end: number }[]>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

/**
 * Owner 13.12: timed words of an asset's speech from a CLOUD engine (the captions engine where the brand's flags allow it — whisper captions
 * were «Opinga uz glot pušadiem»), kept per asset + speech language, so a restart or the next build never sends the same sound again.
 * Separate from `asset_speech` (whisper.cpp): whisper words never overwrite these, and these are preferred when present.
 */
export const assetSpeechCloud = pgTable("asset_speech_cloud", {
  assetId: uuid("asset_id").notNull().references(() => assets.id, { onDelete: "cascade" }),
  language: text("language").notNull(),
  /** `cloud:<engine>` (the provider / model that gave the words) */
  engine: text("engine").notNull(),
  words: jsonb("words").$type<{ text: string; start: number; end: number }[]>().notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.assetId, t.language] })]);

/** Content media kinds (Instagram); document/other are private attachments only. */
export const MEDIA_KINDS = ["image", "video", "audio"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

export type AuthorKind = "user" | "agent" | "system";

/** Internal discussion on any registered entity (src/lib/entities.ts). */
export const comments = pgTable("comments", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  /** One level of replies. */
  parentId: uuid("parent_id"),
  authorKind: text("author_kind").$type<AuthorKind>().notNull().default("user"),
  authorId: uuid("author_id"),
  body: text("body").notNull(),
  mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
  /** [{type, id}] from `#` references. */
  entityRefs: jsonb("entity_refs").$type<{ type: string; id: string }[]>().notNull().default([]),
  seenBy: uuid("seen_by").array().notNull().default(sql`'{}'::uuid[]`),
  pinned: boolean("pinned").notNull().default(false),
  editedAt: ts("edited_at"),
  deletedAt: ts("deleted_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("comments_entity_idx").on(t.entityType, t.entityId, t.createdAt),
  index("comments_mentions_idx").using("gin", t.mentions),
]);

/** A private file attached to an entity (or a comment / checklist item). The bytes live in `assets` under `att/`. */
export const attachments = pgTable("attachments", {
  id: uuid("id").primaryKey().defaultRandom(),
  assetId: uuid("asset_id").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  commentId: uuid("comment_id"),
  checklistItemId: uuid("checklist_item_id"),
  tag: text("tag"),
  label: text("label"),
  /** Shown to the client on public pages (wave 4). */
  clientVisible: boolean("client_visible").notNull().default(false),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
}, (t) => [
  index("attachments_entity_idx").on(t.entityType, t.entityId),
  index("attachments_asset_idx").on(t.assetId),
]);

export const AUDIT_ACTIONS = [
  "create", "update", "delete", "status", "read_c3", "export", "login", "role_change", "link_created", "ai_apply", "undo",
  // M0-1: an original of a pool material with people / unchecked people was opened (who and when).
  "read_original",
] as const;
export type AuditAction = (typeof AUDIT_ACTIONS)[number];
export type ActorKind = "user" | "system" | "agent" | "automation" | "integration" | "client_link";

/** Who changed what: written only through mutate() (src/lib/mutate.ts), insert-only, kept 24 months. */
export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  action: text("action").$type<AuditAction>().notNull(),
  actorKind: text("actor_kind").$type<ActorKind>().notNull(),
  actorId: text("actor_id"),
  /** {field: [old, new]} */
  changes: jsonb("changes").$type<Record<string, [unknown, unknown]>>().notNull().default({}),
  aiRunId: uuid("ai_run_id"),
  runId: uuid("run_id"),
  ipHash: text("ip_hash"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("audit_entity_idx").on(t.entityType, t.entityId, t.createdAt.desc()),
  index("audit_actor_idx").on(t.actorId, t.createdAt),
  index("audit_ai_run_idx").on(t.aiRunId).where(sql`${t.aiRunId} is not null`),
]);

export type SubscriptionReason = "creator" | "assignee" | "mentioned" | "commented" | "manual";

/** Watchers of an entity: receive comment/change notifications (wave 1B/1C). */
export const subscriptions = pgTable("subscriptions", {
  userId: uuid("user_id").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  reason: text("reason").$type<SubscriptionReason>().notNull(),
  muted: boolean("muted").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  primaryKey({ columns: [t.userId, t.entityType, t.entityId] }),
  index("subscriptions_entity_idx").on(t.entityType, t.entityId),
]);

export const NOTIFICATION_KINDS = [
  "assigned", "mentioned", "commented", "watcher_update", "review_requested", "review_done", "due_soon", "overdue",
  "approval_requested", "run_failed", "digest", "ai_budget",
  // 0026 «Команда»: после отключения сотрудника у него остались дела — владельцу предлагается их передать.
  "team_handover",
  // Critic P0-1 / P1-6: the worker is silent (sent by the web process); a lead from an unknown page/mailbox waits for the owner.
  "ops_alert", "lead_unrouted",
  // W3 (Telegram): PIN заблокирован после 5 ошибок; клиент попросил не писать (S13, S14).
  "security_alert", "client_unsubscribed",
  // M1-10: the nine Telegram types of «Маркетинг» (src/lib/marketing/notify/catalog.ts)
  "mkt_attention", "mkt_alarm", "mkt_autopause", "mkt_recommend", "mkt_result", "mkt_connection", "mkt_killswitch", "mkt_pool_bot", "mkt_weekly",
  // 16.12 «Входящие»: диалог передан человеку; новое сообщение клиента; новая заявка (строки для пуша, entity = conversation).
  "conversation_assigned", "new_message", "lead",
  // 0060: ИИ предлагает первый ответ клиенту — ждёт одобрения (пуш тому, кто на смене; без текста клиента).
  "ai_reply",
  // 0062 «Правила расчёта»: the estimate assistant could not write a correction as a formula — «Ждёт доработки», owner in Telegram.
  "estimate_method_request",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type NotificationAction = { key: string; label: string };

/** Personal inbox of a user: feeds «Решения» and Telegram delivery (wave 1C). */
export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  kind: text("kind").$type<NotificationKind>().notNull(),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  actorId: text("actor_id"),
  actions: jsonb("actions").$type<NotificationAction[]>().notNull().default([]),
  readAt: ts("read_at"),
  resolvedAt: ts("resolved_at"),
  deliveredTgAt: ts("delivered_tg_at"),
  tgMessageId: text("tg_message_id"),
  /** 0058: when the web push for this notification went out (one push per notification). */
  pushedAt: ts("pushed_at"),
  dedupeKey: text("dedupe_key"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("notifications_user_idx").on(t.userId, t.readAt, t.createdAt.desc()),
  index("notifications_open_idx").on(t.userId, t.resolvedAt).where(sql`${t.resolvedAt} is null`),
  uniqueIndex("notifications_dedupe_idx").on(t.userId, t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
]);

export type Comment = typeof comments.$inferSelect;
export type AttachmentRow = typeof attachments.$inferSelect;
