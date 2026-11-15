/** Content and marketing: posts, IG account, ideas, campaigns. */
import {
  pgTable, uuid, text, integer, jsonb, boolean, index,
} from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { postFormatEnum, postStatusEnum, pillarEnum, langEnum, businessEnum, channelEnum, campaignStatusEnum } from "./core";
import type { Frame, VideoOptions, Lang } from "./core";

export const posts = pgTable("posts", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull().default("polar"),
  format: postFormatEnum("format").notNull(),
  status: postStatusEnum("status").notNull().default("draft"),
  pillar: pillarEnum("pillar"),
  language: langEnum("language").notNull().default("lv"),
  /** Free-text brief from the user (typed or transcribed voice note). */
  brief: text("brief").notNull().default(""),
  caption: text("caption").notNull().default(""),
  hashtags: jsonb("hashtags").$type<string[]>().notNull().default([]),
  /** Template-driven frames: one per story/post/slide. */
  frames: jsonb("frames").$type<Frame[]>().notNull().default([]),
  sourceAssetIds: jsonb("source_asset_ids").$type<string[]>().notNull().default([]),
  /** Rendered output asset ids, in publish order. */
  outputAssetIds: jsonb("output_asset_ids").$type<string[]>().notNull().default([]),
  coverAssetId: uuid("cover_asset_id"),
  videoOptions: jsonb("video_options").$type<VideoOptions>(),
  scheduledAt: ts("scheduled_at"),
  publishedAt: ts("published_at"),
  igMediaIds: jsonb("ig_media_ids").$type<string[]>().notNull().default([]),
  igPermalink: text("ig_permalink"),
  error: text("error"),
  attempts: integer("attempts").notNull().default(0),
  /** Telegram message that carries the preview, so approvals can edit it. */
  telegramChatId: text("telegram_chat_id"),
  telegramMessageId: integer("telegram_message_id"),
  hypothesisId: uuid("hypothesis_id"),
  createdBy: uuid("created_by"),
  approvedBy: uuid("approved_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("posts_status_idx").on(t.status),
  index("posts_scheduled_idx").on(t.scheduledAt),
]);

export const postEvents = pgTable("post_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  postId: uuid("post_id").notNull(),
  type: text("type").notNull(),
  message: text("message").notNull().default(""),
  actor: text("actor").notNull().default("system"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("post_events_post_idx").on(t.postId)]);

/** Instagram connection. Tokens are encrypted at rest. */
export const igAccount = pgTable("ig_account", {
  id: integer("id").primaryKey().default(1),
  igUserId: text("ig_user_id").notNull(),
  username: text("username"),
  accessTokenEnc: text("access_token_enc").notNull(),
  tokenExpiresAt: ts("token_expires_at"),
  loginMode: text("login_mode").notNull().default("instagram"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const contentIdeas = pgTable("content_ideas", {
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title").notNull(),
  format: postFormatEnum("format").notNull(),
  pillar: pillarEnum("pillar").notNull(),
  hook: text("hook").notNull().default(""),
  cta: text("cta").notNull().default(""),
  used: boolean("used").notNull().default(false),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export type Segment = { tags?: string[]; inactiveDays?: number; minVisits?: number; hasOrderKind?: "cleaning" | "sewing"; language?: Lang; /** marks seeded demo data */ demo?: boolean };

export const campaigns = pgTable("campaigns", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  name: text("name").notNull(),
  channel: channelEnum("channel").notNull(),
  segment: jsonb("segment").$type<Segment>().notNull().default({}),
  text: text("text").notNull().default(""),
  status: campaignStatusEnum("status").notNull().default("draft"),
  scheduledAt: ts("scheduled_at"),
  sentAt: ts("sent_at"),
  stats: jsonb("stats").$type<{ recipients: number; delivered: number; replied: number; booked: number }>().notNull().default({ recipients: 0, delivered: 0, replied: 0, booked: 0 }),
  createdAt: ts("created_at").notNull().defaultNow(),
});
