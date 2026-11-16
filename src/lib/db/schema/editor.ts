import { pgTable, uuid, boolean, text, index } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

/**
 * Photo library of a brand (package C, SOCIAL-ASSIST-PORT F10). The file itself is an `assets` row (private `att/…` key, class C2
 * by default); this row says whose it is and whether a model may see it. «Можно показывать ИИ» is off by default; turning it on
 * (owner only, audited) sets `assets.data_class = 'C1'` and `visibility = 'public'` — the only condition the gateway accepts.
 */
export const brandPhotos = pgTable("brand_photos", {
  assetId: uuid("asset_id").primaryKey(),
  business: businessEnum("business").notNull(),
  title: text("title").notNull().default(""),
  /** The owner has said people are recognisable on the photo: the toggle then needs a second, explicit confirmation. */
  hasPeople: boolean("has_people").notNull().default(false),
  aiAllowed: boolean("ai_allowed").notNull().default(false),
  aiAllowedBy: uuid("ai_allowed_by"),
  aiAllowedAt: ts("ai_allowed_at"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("brand_photos_biz_idx").on(t.business, t.createdAt)]);
export type BrandPhoto = typeof brandPhotos.$inferSelect;
