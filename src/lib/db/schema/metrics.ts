/** Metrics: Instagram insights, ad insights, weekly reports (wave 3: metric_daily, goals). */
import {
  pgTable, uuid, text, integer, jsonb, numeric, date, index,
} from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const mediaInsights = pgTable("media_insights", {
  igMediaId: text("ig_media_id").primaryKey(),
  postId: uuid("post_id"),
  mediaType: text("media_type"),
  permalink: text("permalink"),
  postedAt: ts("posted_at"),
  views: integer("views").notNull().default(0),
  reach: integer("reach").notNull().default(0),
  likes: integer("likes").notNull().default(0),
  comments: integer("comments").notNull().default(0),
  saves: integer("saves").notNull().default(0),
  shares: integer("shares").notNull().default(0),
  interactions: integer("interactions").notNull().default(0),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
});

export const accountDaily = pgTable("account_daily", {
  day: date("day").primaryKey(),
  followers: integer("followers"),
  reach: integer("reach"),
  views: integer("views"),
  profileLinksTaps: integer("profile_links_taps"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
});

export const adInsightsDaily = pgTable("ad_insights_daily", {
  id: text("id").primaryKey(), // `${day}:${campaignId}`
  day: date("day").notNull(),
  campaignId: text("campaign_id").notNull(),
  campaignName: text("campaign_name").notNull().default(""),
  business: businessEnum("business").notNull().default("polar"),
  spend: numeric("spend", { precision: 12, scale: 2 }).notNull().default("0"),
  impressions: integer("impressions").notNull().default(0),
  reach: integer("reach").notNull().default(0),
  clicks: integer("clicks").notNull().default(0),
  leads: integer("leads").notNull().default(0),
  messages: integer("messages").notNull().default(0),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
}, (t) => [index("ad_insights_day_idx").on(t.day)]);

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull(),
  summary: text("summary").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});
