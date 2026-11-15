/**
 * Feedback (wave 4, package 4B; SPEC §3.14, D-48): one row per rating a client left (internal form `/f/<token>`)
 * or a person typed in by hand. A second submit through the same link updates the row (`link_id` is unique).
 *
 * Statuses are the owner's words: new / in_progress / closed. `public_ok` = the client ticked «можно опубликовать отзыв»:
 * only then «Взять в контент» is allowed. Links to the follow-ups (task, lab idea, post) live on the row.
 */
import { pgTable, uuid, text, smallint, integer, boolean, index, check } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const FEEDBACK_SOURCES = ["visit", "order", "manual"] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
export const FEEDBACK_STATUSES = ["new", "in_progress", "closed"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];

export const feedback = pgTable("feedback", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  contactId: uuid("contact_id"),
  /** visit = Polar booking, order = HomeStory order, manual = typed in by a person. */
  source: text("source").$type<FeedbackSource>().notNull().default("manual"),
  /** The visit / order the rating is about (entity registry types `booking`, `order`). */
  refType: text("ref_type"),
  refId: text("ref_id"),
  /** The client link the rating came through; unique → a repeated submit updates this row. */
  linkId: uuid("link_id").unique(),
  rating: smallint("rating").notNull(),
  text: text("text").notNull().default(""),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
  status: text("status").$type<FeedbackStatus>().notNull().default("new"),
  /** The client agreed to publish the review (checkbox on /f). */
  publicOk: boolean("public_ok").notNull().default(false),
  handledBy: uuid("handled_by"),
  handledAt: ts("handled_at"),
  /** How many times the client submitted through the link (1 = once). */
  submits: integer("submits").notNull().default(1),
  taskId: uuid("task_id"),
  labItemId: uuid("lab_item_id"),
  postId: uuid("post_id"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  check("feedback_rating_chk", sql`${t.rating} between 1 and 5`),
  index("feedback_biz_created_idx").on(t.business, t.createdAt),
  index("feedback_status_idx").on(t.status),
  index("feedback_contact_idx").on(t.contactId),
  index("feedback_ref_idx").on(t.refType, t.refId),
]);

export type FeedbackRow = typeof feedback.$inferSelect;
