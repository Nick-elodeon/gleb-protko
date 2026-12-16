/**
 * 0057: один клиент — все способы связи (`contact_identities`), подсказки «возможный дубль» (`contact_duplicates`),
 * журнал склеек для «Расклеить» (`contact_merges`).
 */
import { pgTable, uuid, text, integer, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { contacts } from "./crm";

export const IDENTITY_KINDS = ["phone", "email", "ig_id", "ig_username", "tg_id", "wa_id", "messenger_psid"] as const;
export type IdentityKind = (typeof IDENTITY_KINDS)[number];
/** Откуда знаем способ связи: `contact` — карточка/приход сообщения, `bitrix` — перенос, `staff` — добавил человек, `merge` — приехал при склейке. */
export type IdentitySource = "contact" | "bitrix" | "inbound" | "staff" | "merge";

export const contactIdentities = pgTable("contact_identities", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  kind: text("kind").$type<IdentityKind>().notNull(),
  /** Нормализованное значение: телефон E.164, почта и логин в нижнем регистре, остальное как есть. */
  value: text("value").notNull(),
  /** Ключ канала для подписи: whatsapp | instagram | email | telegram_bot | messenger | calls | form | bitrix | null. */
  channel: text("channel"),
  business: text("business"),
  source: text("source").$type<IdentitySource>().notNull().default("contact"),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("contact_identities_key_idx").on(t.kind, t.value), index("contact_identities_contact_idx").on(t.contactId)]);

export type DuplicateReason = { kind: string; value?: string; weight: number };
export const contactDuplicates = pgTable("contact_duplicates", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** `contactA` < `contactB` (CHECK): пара хранится один раз. */
  contactA: uuid("contact_a").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  contactB: uuid("contact_b").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  score: integer("score").notNull().default(0),
  reasons: jsonb("reasons").$type<DuplicateReason[]>().notNull().default([]),
  status: text("status").$type<"open" | "distinct" | "merged">().notNull().default("open"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  decidedBy: uuid("decided_by"),
  decidedAt: ts("decided_at"),
}, (t) => [uniqueIndex("contact_duplicates_pair_idx").on(t.contactA, t.contactB), index("contact_duplicates_b_idx").on(t.contactB)]);

/** Что переехало при склейке: таблица → первичные ключи строк (чтобы вернуть обратно). */
export type MergeMoved = Record<string, string[]>;
export const contactMerges = pgTable("contact_merges", {
  id: uuid("id").primaryKey().defaultRandom(),
  keptId: uuid("kept_id").notNull().references(() => contacts.id, { onDelete: "cascade" }),
  absorbedId: uuid("absorbed_id").notNull(),
  /** Вся строка поглощённой карточки до склейки. */
  absorbed: jsonb("absorbed").$type<Record<string, unknown>>().notNull(),
  /** Поля оставленной карточки до склейки (только те, что склейка изменила). */
  keptBefore: jsonb("kept_before").$type<Record<string, unknown>>().notNull(),
  choices: jsonb("choices").$type<Record<string, unknown>>().notNull().default({}),
  moved: jsonb("moved").$type<MergeMoved>().notNull().default({}),
  counts: jsonb("counts").$type<Record<string, number>>().notNull().default({}),
  mergedBy: uuid("merged_by"),
  mergedAt: ts("merged_at").notNull().defaultNow(),
  undoUntil: ts("undo_until").notNull(),
  undoneAt: ts("undone_at"),
  undoneBy: uuid("undone_by"),
}, (t) => [index("contact_merges_kept_idx").on(t.keptId, t.mergedAt)]);

export type ContactIdentity = typeof contactIdentities.$inferSelect;
export type ContactDuplicate = typeof contactDuplicates.$inferSelect;
export type ContactMerge = typeof contactMerges.$inferSelect;
