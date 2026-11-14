import {
  pgTable, pgEnum, uuid, text, integer, timestamp, jsonb, boolean, numeric, date, index, uniqueIndex, real,
} from "drizzle-orm/pg-core";

export const roleEnum = pgEnum("role", ["owner", "editor", "viewer"]);
export const assetKindEnum = pgEnum("asset_kind", ["image", "video", "audio"]);
export const postFormatEnum = pgEnum("post_format", ["story", "post", "carousel", "reel"]);
export const postStatusEnum = pgEnum("post_status", [
  "draft", "generating", "ready", "pending_approval", "approved", "scheduled",
  "publishing", "published", "failed", "rejected",
]);
export const pillarEnum = pgEnum("pillar", [
  "experience", "education", "community", "offer", "results", "home_tubs",
]);
export const langEnum = pgEnum("lang", ["lv", "ru", "en"]);
/** Business direction. Every operational record belongs to one of them. */
export const businessEnum = pgEnum("business", ["polar", "homestory"]);
export const channelEnum = pgEnum("channel", ["instagram", "whatsapp", "telegram", "email", "sms", "phone", "web", "altegio", "meta_lead"]);
export const convStatusEnum = pgEnum("conv_status", ["open", "pending", "closed"]);
export const msgDirEnum = pgEnum("msg_dir", ["in", "out", "note"]);
export const dealStatusEnum = pgEnum("deal_status", ["open", "won", "lost"]);
export const orderKindEnum = pgEnum("order_kind", ["cleaning", "sewing"]);
export const orderStageEnum = pgEnum("order_stage", [
  "new", "measure", "quote", "prepaid", "pickup", "in_work", "ready", "delivery", "done", "cancelled",
]);
export const campaignStatusEnum = pgEnum("campaign_status", ["draft", "scheduled", "sending", "sent", "failed"]);
export const hypothesisStatusEnum = pgEnum("hypothesis_status", ["idea", "hypothesis", "testing", "result", "decided"]);

const ts = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull().default(""),
  passwordHash: text("password_hash").notNull(),
  role: roleEnum("role").notNull().default("editor"),
  telegramChatId: text("telegram_chat_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("users_email_idx").on(t.email)]);

/** Single-row brand kit (id = 1). Drives templates and AI tone. */
export const brand = pgTable("brand", {
  id: integer("id").primaryKey().default(1),
  name: text("name").notNull().default("Polar Recovery Club"),
  handle: text("handle").notNull().default("@polar_recovery_club"),
  bookingUrl: text("booking_url").notNull().default("https://prc.altegio.me/company/1359921/personal/select-services"),
  address: text("address").notNull().default("Jaunā iela 12, Piņķi"),
  colors: jsonb("colors").$type<BrandColors>().notNull(),
  logoAssetId: uuid("logo_asset_id"),
  tone: text("tone").notNull(),
  forbiddenClaims: text("forbidden_claims").notNull(),
  defaultLanguages: jsonb("default_languages").$type<Lang[]>().notNull().default(["lv", "ru"]),
  ctas: jsonb("ctas").$type<Record<Lang, string>>().notNull(),
  hashtags: jsonb("hashtags").$type<string[]>().notNull().default([]),
  postingSlots: jsonb("posting_slots").$type<PostingSlot[]>().notNull().default([]),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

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
  /** AI description of the image (used to pick templates and write copy). */
  description: text("description"),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("assets_created_idx").on(t.createdAt)]);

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

export const bookings = pgTable("bookings", {
  id: text("id").primaryKey(), // Altegio record id
  startsAt: ts("starts_at").notNull(),
  createdAtSource: ts("created_at_source"),
  serviceTitle: text("service_title").notNull().default(""),
  staffName: text("staff_name").notNull().default(""),
  /** SHA-256 of client phone/id — we never store raw personal data. */
  clientHash: text("client_hash"),
  isFirstVisit: boolean("is_first_visit").notNull().default(false),
  status: text("status").notNull().default("booked"), // booked | attended | no_show | cancelled
  amount: numeric("amount", { precision: 12, scale: 2 }).notNull().default("0"),
  source: text("source"), // utm / channel if Altegio has it
  contactId: uuid("contact_id"),
  raw: jsonb("raw").$type<Record<string, unknown>>().notNull().default({}),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [index("bookings_starts_idx").on(t.startsAt)]);

export const hypotheses = pgTable("hypotheses", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  title: text("title").notNull(),
  ifThen: text("if_then").notNull().default(""),
  metric: text("metric").notNull().default(""),
  target: text("target").notNull().default(""),
  budget: text("budget").notNull().default(""),
  status: hypothesisStatusEnum("status").notNull().default("idea"),
  startsOn: date("starts_on"),
  endsOn: date("ends_on"),
  result: text("result").notNull().default(""),
  decision: text("decision").notNull().default(""), // scale | iterate | kill
  owner: text("owner").notNull().default(""),
  createdAt: ts("created_at").notNull().defaultNow(),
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

export const reports = pgTable("reports", {
  id: uuid("id").primaryKey().defaultRandom(),
  periodStart: date("period_start").notNull(),
  periodEnd: date("period_end").notNull(),
  metrics: jsonb("metrics").$type<Record<string, unknown>>().notNull(),
  summary: text("summary").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const telegramSessions = pgTable("telegram_sessions", {
  chatId: text("chat_id").primaryKey(),
  /** Assets collected since the last command (media groups arrive as separate updates). */
  pendingAssetIds: jsonb("pending_asset_ids").$type<string[]>().notNull().default([]),
  pendingBrief: text("pending_brief").notNull().default(""),
  /** When set, the next text/voice message is an edit instruction for this post. */
  editingPostId: uuid("editing_post_id"),
  lastMediaGroupId: text("last_media_group_id"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

// ---------- JSON types ----------
// ================================================================== CRM / inbox / operations

/** One person, possibly a client of both businesses. */
export const contacts = pgTable("contacts", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().default(""),
  phone: text("phone"),
  email: text("email"),
  igUsername: text("ig_username"),
  igUserId: text("ig_user_id"),
  telegramId: text("telegram_id"),
  telegramUsername: text("telegram_username"),
  language: langEnum("language").notNull().default("lv"),
  businesses: jsonb("businesses").$type<Business[]>().notNull().default([]),
  tags: jsonb("tags").$type<string[]>().notNull().default([]),
  source: channelEnum("source"),
  address: text("address"),
  note: text("note").notNull().default(""),
  /** GDPR: marketing consent per channel, with timestamp. */
  consent: jsonb("consent").$type<Partial<Record<"email" | "whatsapp" | "sms" | "telegram", string>>>().notNull().default({}),
  altegioClientId: text("altegio_client_id"),
  visits: integer("visits").notNull().default(0),
  lastVisitAt: ts("last_visit_at"),
  ltv: numeric("ltv", { precision: 12, scale: 2 }).notNull().default("0"),
  lastActivityAt: ts("last_activity_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("contacts_phone_idx").on(t.phone), index("contacts_email_idx").on(t.email),
  index("contacts_ig_idx").on(t.igUserId), index("contacts_activity_idx").on(t.lastActivityAt),
]);

export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  channel: channelEnum("channel").notNull(),
  /** Thread id on the provider side (IG scoped id, WA phone, TG chat id, email thread). */
  externalId: text("external_id").notNull(),
  contactId: uuid("contact_id").notNull(),
  status: convStatusEnum("status").notNull().default("open"),
  assigneeId: uuid("assignee_id"),
  unread: integer("unread").notNull().default(0),
  lastMessageAt: ts("last_message_at").notNull().defaultNow(),
  lastPreview: text("last_preview").notNull().default(""),
  /** Customer-service window closes (IG/WA 24h rule). */
  windowEndsAt: ts("window_ends_at"),
  slaDueAt: ts("sla_due_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("conv_ext_idx").on(t.channel, t.externalId, t.business),
  index("conv_last_idx").on(t.lastMessageAt),
]);

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  conversationId: uuid("conversation_id").notNull(),
  direction: msgDirEnum("direction").notNull(),
  text: text("text").notNull().default(""),
  attachments: jsonb("attachments").$type<{ url: string; mime: string; name?: string }[]>().notNull().default([]),
  externalId: text("external_id"),
  authorId: uuid("author_id"),
  delivery: text("delivery").notNull().default("sent"), // queued | sent | delivered | read | failed
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("msg_conv_idx").on(t.conversationId, t.createdAt), uniqueIndex("msg_ext_idx").on(t.externalId)]);

export const deals = pgTable("deals", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  contactId: uuid("contact_id").notNull(),
  title: text("title").notNull(),
  /** Stage key from PIPELINES[business]. */
  stage: text("stage").notNull(),
  status: dealStatusEnum("status").notNull().default("open"),
  value: numeric("value", { precision: 12, scale: 2 }).notNull().default("0"),
  source: channelEnum("source"),
  campaign: text("campaign"),
  ownerId: uuid("owner_id"),
  lostReason: text("lost_reason"),
  expectedAt: ts("expected_at"),
  stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
  closedAt: ts("closed_at"),
}, (t) => [index("deals_biz_idx").on(t.business, t.status)]);

export type OrderItem = { room: string; windows: number; widthCm?: number; heightCm?: number; fabric?: string; kind: string; price?: number };

/** HomeStory operational order: dry cleaning or custom sewing. */
export const orders = pgTable("orders", {
  id: uuid("id").primaryKey().defaultRandom(),
  number: integer("number").notNull(),
  kind: orderKindEnum("kind").notNull(),
  stage: orderStageEnum("stage").notNull().default("new"),
  contactId: uuid("contact_id").notNull(),
  dealId: uuid("deal_id"),
  address: text("address").notNull().default(""),
  items: jsonb("items").$type<OrderItem[]>().notNull().default([]),
  total: numeric("total", { precision: 12, scale: 2 }).notNull().default("0"),
  prepaid: numeric("prepaid", { precision: 12, scale: 2 }).notNull().default("0"),
  paid: numeric("paid", { precision: 12, scale: 2 }).notNull().default("0"),
  measureAt: ts("measure_at"),
  pickupAt: ts("pickup_at"),
  dueAt: ts("due_at"),
  deliveryAt: ts("delivery_at"),
  assigneeId: uuid("assignee_id"),
  note: text("note").notNull().default(""),
  stageChangedAt: ts("stage_changed_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("orders_number_idx").on(t.number), index("orders_stage_idx").on(t.stage)]);

export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  title: text("title").notNull(),
  dueAt: ts("due_at"),
  done: boolean("done").notNull().default(false),
  contactId: uuid("contact_id"),
  dealId: uuid("deal_id"),
  orderId: uuid("order_id"),
  assigneeId: uuid("assignee_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  doneAt: ts("done_at"),
}, (t) => [index("tasks_due_idx").on(t.done, t.dueAt)]);

/** Everything that happened to a contact, for the timeline. */
export const activities = pgTable("activities", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull(),
  business: businessEnum("business"),
  kind: text("kind").notNull(), // message | deal_stage | order_stage | visit | note | campaign | task
  text: text("text").notNull().default(""),
  ref: text("ref"),
  actor: text("actor").notNull().default("system"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("act_contact_idx").on(t.contactId, t.createdAt)]);

export const replyTemplates = pgTable("reply_templates", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  title: text("title").notNull(),
  text: text("text").notNull(),
  shortcut: text("shortcut"),
  language: langEnum("language").notNull().default("ru"),
});

export type Segment = { tags?: string[]; inactiveDays?: number; minVisits?: number; hasOrderKind?: "cleaning" | "sewing"; language?: Lang };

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

/** Event-triggered messages: booking reminders, win-back, order status updates. */
export const automations = pgTable("automations", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  key: text("key").notNull(),
  name: text("name").notNull(),
  trigger: text("trigger").notNull(), // booking_before | visit_after | inactive | order_stage | lead_new | birthday
  param: text("param").notNull().default(""), // hours / days / stage key
  channel: channelEnum("channel").notNull(),
  text: text("text").notNull(),
  enabled: boolean("enabled").notNull().default(true),
  sent30d: integer("sent_30d").notNull().default(0),
}, (t) => [uniqueIndex("automations_key_idx").on(t.business, t.key)]);

/** Raw inbound webhooks: stored first, processed by the worker; dedupe by provider key. */
export const webhookEvents = pgTable("webhook_events", {
  id: uuid("id").primaryKey().defaultRandom(),
  provider: text("provider").notNull(),
  dedupeKey: text("dedupe_key").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
  processedAt: ts("processed_at"),
  error: text("error"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("webhook_dedupe_idx").on(t.provider, t.dedupeKey)]);

export type Lang = "lv" | "ru" | "en";
export type Business = "polar" | "homestory";
export type BrandColors = { bg: string; ink: string; ice: string; accent: string; muted: string };
export type PostingSlot = { weekday: number; time: string; format: "story" | "post" | "carousel" | "reel" };
export type Frame = {
  template: string;
  assetId?: string | null;
  fields: Record<string, string>;
};
export type VideoOptions = {
  removeSilence: boolean;
  maxDurationSec: number;
  captions: boolean;
  endCard: boolean;
  musicAssetId?: string | null;
  coverTitle?: string;
};

export type User = typeof users.$inferSelect;
export type Asset = typeof assets.$inferSelect;
export type Post = typeof posts.$inferSelect;
export type Brand = typeof brand.$inferSelect;
export type Hypothesis = typeof hypotheses.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type Deal = typeof deals.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Campaign = typeof campaigns.$inferSelect;
export type Automation = typeof automations.$inferSelect;
