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
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [
  index("posts_status_idx").on(t.status),
  index("posts_scheduled_idx").on(t.scheduledAt),
  uniqueIndex("posts_launch_key_idx").on(t.createdBy, t.business, t.launchKey).where(sql`${t.launchKey} is not null`),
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
