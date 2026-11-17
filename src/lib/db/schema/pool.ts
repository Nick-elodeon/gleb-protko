import { pgTable, uuid, text, boolean, jsonb, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

/**
 * Material pool, minimal M0-1 core (MARKETING-PLAN A.0, 06-material-pool C1). `assets` stays the byte store (key, mime,
 * size, sha256, thumb_key); the meaning and the privacy policy of a raw upload live here. M1-6 adds the rest of C1 (tags,
 * quality, rights, collections, usages…) with ADD COLUMN / CREATE TABLE only.
 *
 * Privacy defaults: a new material is private (`pool/…` key, `visibility=private`, C2), `people_state=unknown`, no AI.
 * `aiMayDescribe()` (src/lib/pool/gate.ts) decides before any model call.
 */
export type MaterialKind = "photo" | "video" | "voice" | "text";
export type MaterialState = "inbox" | "ready" | "hold" | "archived" | "trashed";
/** unknown — nobody checked (grey); none — no people (confirmed by a person or the local detector); present — people/faces. */
export type PeopleState = "unknown" | "none" | "present";
/** Who set `people_state`: a person or the local face detector (no recognition, only «есть лицо»). */
export type PeopleSource = "human" | "detector";
export type MaterialSourceKind = "telegram" | "web" | "drive" | "order" | "booking" | "photos_picker";

export const materialItems = pgTable("material_items", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** null = «Общее» (no business): visible to everyone with `pool.read`. */
  business: businessEnum("business"),
  kind: text("kind").$type<MaterialKind>().notNull(),
  /** Current file (null for text materials). */
  assetId: uuid("asset_id"),
  /** Caption / note of a person (may hold personal data: never sent to a model). */
  note: text("note"),
  /** AI or human description. */
  description: text("description"),
  tagsAi: jsonb("tags_ai").$type<string[]>().notNull().default([]),
  /** EXIF DateTimeOriginal (read BEFORE the EXIF is stripped), else the Telegram message date / upload time. */
  capturedAt: ts("captured_at"),
  state: text("state").$type<MaterialState>().notNull().default("inbox"),
  peopleState: text("people_state").$type<PeopleState>().notNull().default("unknown"),
  peopleSource: text("people_source").$type<PeopleSource>(),
  peopleSetBy: uuid("people_set_by"),
  peopleSetAt: ts("people_set_at"),
  /** Hard block: never to AI, never published without written consent. */
  minorsPossible: boolean("minors_possible").notNull().default(false),
  /** Caption / transcript mentions a special category (health): never to AI. */
  sensitive: boolean("sensitive").notNull().default(false),
  /** «Можно показывать ИИ» — the owner's explicit decision for this material (audited). */
  aiAllowed: boolean("ai_allowed").notNull().default(false),
  aiAllowedBy: uuid("ai_allowed_by"),
  aiAllowedAt: ts("ai_allowed_at"),
  sourceKind: text("source_kind").$type<MaterialSourceKind>().notNull().default("web"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
}, (t) => [
  index("material_items_biz_state_idx").on(t.business, t.state, sql`${t.capturedAt} desc`, t.id),
  index("material_items_asset_idx").on(t.assetId),
]);
export type MaterialItem = typeof materialItems.$inferSelect;
