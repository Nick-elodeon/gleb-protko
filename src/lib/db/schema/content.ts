/** Content and marketing: posts, IG account, ideas, campaigns. */
import {
  pgTable, uuid, text, integer, jsonb, boolean, index, uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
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
  /** Wave 5 (0011): the same slides as 1080×1920 frames for Instagram/Facebook stories (B builds them, E sends them). Empty = none. */
  storyAssetIds: jsonb("story_asset_ids").$type<string[]>().notNull().default([]),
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
  // ---- wave 5 (package A, migration 0010_content_foundation): carousel composition, versions, plan link, checks.
  /** Composition v2 (content-core `CarouselComposition`: slides, roles, visual strategy, provenance). Null for old posts (`frames`). */
  composition: jsonb("composition").$type<Record<string, unknown>>(),
  /** Goal preset (content-core `STYLE_PRESET_IDS`: auto, sale, brand, education…). */
  preset: text("preset"),
  /** Where the post came from: style | occasion | trend | niche | best | plan | manual. */
  origin: text("origin"),
  /** Current `post_versions.version`; 0 = no versions yet (posts before wave 5). */
  currentVersion: integer("current_version").notNull().default(0),
  ideaId: uuid("idea_id"),
  /** Last quality report (content-core `QualityReport` + GP checks). */
  quality: jsonb("quality").$type<Record<string, unknown>>(),
  /** Design lessons applied to this post (ids + rule text at generation time). */
  lessonSnapshot: jsonb("lesson_snapshot").$type<Record<string, unknown>>(),
  /**
   * Carousel options asked at creation (SA «Формат» and «Дизайн» of the composer): `format` = slide canvas 4:5 / 1:1 / 9:16 (Stories),
   * `design` = the look the first version is built with. Null = 4:5 and the brand's default look (every carousel before 0040).
   */
  carouselOptions: jsonb("carousel_options").$type<{ format?: "4:5" | "1:1" | "9:16"; design?: string; /** «Что сделать» read into a plan (brief-plan.ts) */ plan?: import("@/lib/content/carousel/brief-plan").BriefPlan }>(),
  /** M1-9 (P2-19): music of a video — own | licensed | none | ig_library (the Instagram library is not licensed for paid ads). null = not answered. */
  music: text("music"),
  createdBy: uuid("created_by"),
  approvedBy: uuid("approved_by"),
  /** Home composer request id (0041): one person + one business + one request = at most one carousel (race-safe, ON CONFLICT). */
  launchKey: text("launch_key"),
  /** Library «В архив» (0049, owner 13.12): hidden from the Library list, kept everywhere else; null = in the Library. */
  archivedAt: ts("archived_at"),
  /** Library «Удалить» (0049): soft delete with «Отменить»; hidden from the Library. Only never-published drafts get it. */
  deletedAt: ts("deleted_at"),
  /** Stage 2 «Повторять» (0050): the series this post is one occurrence of (`post_series`); every occurrence is its own post. */
  seriesId: uuid("series_id"),
  /** The occurrence's own local day (YYYY-MM-DD, Europe/Riga) in its series: its key, kept when the post is moved to another time. */
  seriesDate: text("series_date"),
  /**
   * Stage 2 (0050, owner 13.12): a story that needs an Instagram sticker (link, poll, question, music, location) the API cannot put.
   * Set = the story is not sent to Instagram: at its time a Telegram reminder brings the ready files, the link and the note, and «Выложил»
   * marks it published by hand. Null = an ordinary story.
   */
  storySticker: jsonb("story_sticker").$type<{ link?: string; note?: string }>(),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("posts_status_idx").on(t.status),
  index("posts_scheduled_idx").on(t.scheduledAt),
  uniqueIndex("posts_launch_key_idx").on(t.createdBy, t.business, t.launchKey).where(sql`${t.launchKey} is not null`),
  // one post per day of a series, deleted ones included (a removed day is never made again by the window job)
  uniqueIndex("posts_series_date_idx").on(t.seriesId, t.seriesDate).where(sql`${t.seriesId} is not null`),
]);

/**
 * Stage 2 (0050): a repeat of a post — «каждый понедельник в 08:00 до 31 января» (`mode` rule) or chosen days (`mode` dates).
 * The posts are made one per day (a copy of the source post with its current version) for the next 60 days; a daily job makes the next ones.
 * Approving the series once approves each made occurrence through the usual `approvePost` (the send-time checks run per post);
 * a post whose content differs from `approvedHash` waits for its own approval.
 */
export const postSeries = pgTable("post_series", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  sourcePostId: uuid("source_post_id").notNull(),
  /** rule | dates */
  mode: text("mode").$type<"rule" | "dates">().notNull(),
  /** weekly | daily | weekdays (rule only) */
  freq: text("freq").$type<"weekly" | "daily" | "weekdays">(),
  interval: integer("interval").notNull().default(1),
  /** ISO weekdays 1 = Monday … 7 = Sunday (weekly). */
  byWeekday: jsonb("by_weekday").$type<number[]>().notNull().default([]),
  /** Wall-clock HH:MM in `tz`. */
  time: text("time").notNull(),
  tz: text("tz").notNull().default("Europe/Riga"),
  startDate: text("start_date").notNull(),
  /** Inclusive end day (rule); the last chosen day (dates). */
  untilDate: text("until_date").notNull(),
  /** mode dates: the chosen days, and a time per day where it differs from `time`. */
  dates: jsonb("dates").$type<string[]>().notNull().default([]),
  times: jsonb("times").$type<Record<string, string>>().notNull().default({}),
  /** Removed days: never made (again). */
  exdates: jsonb("exdates").$type<string[]>().notNull().default([]),
  /** Where and how the occurrences go out (as the publish dialog chose); empty = the post's default channels. */
  channels: jsonb("channels").$type<string[]>().notNull().default([]),
  format: text("format").$type<"feed" | "story">(),
  approvedBy: uuid("approved_by"),
  approvedAt: ts("approved_at"),
  /** `postFingerprint` of the content that was approved: a new occurrence with the same content is approved by the series. */
  approvedHash: text("approved_hash"),
  paused: boolean("paused").notNull().default(false),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
}, (t) => [index("post_series_business_idx").on(t.business)]);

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
  // ---- wave 5 (package A): the content plan. Old rows keep `used`; migration maps used → status 'done'.
  /** null = not assigned to a business yet (ideas before wave 5). */
  business: businessEnum("business"),
  status: text("status").$type<ContentIdeaStatus>().notNull().default("new"),
  /** Target day of the idea (plan grid). */
  plannedAt: ts("planned_at"),
  details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
  /** manual | plan | trend | occasion | lab | bot */
  source: text("source").notNull().default("manual"),
  postId: uuid("post_id"),
  planRunId: uuid("plan_run_id"),
  updatedAt: ts("updated_at"),
  // ---- 0035 idea engine (IE3): an idea that develops a leader (an earlier idea whose post beat the brand's norm).
  /** The leader's own idea; null for every other idea. */
  parentIdeaId: uuid("parent_idea_id"),
  /** leader-rework | leader-similar; null = not a leader development. */
  lineage: text("lineage"),
}, (t) => [index("content_ideas_plan_idx").on(t.business, t.plannedAt)]);
export const CONTENT_IDEA_STATUSES = ["new", "planned", "in_work", "done", "dropped"] as const;
export type ContentIdeaStatus = (typeof CONTENT_IDEA_STATUSES)[number];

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
