/** Core: enums shared by all modules, users, brand kit, settings, Telegram sessions, JSON types. */
import { pgTable, pgEnum, uuid, text, integer, jsonb, boolean, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";

/** Permission level (D-42). `editor` is legacy: migrated to `manager`, kept in the enum unused. */
export const roleEnum = pgEnum("role", ["owner", "editor", "viewer", "manager", "staff"]);
/** image/video/audio — content media; document/other — private attachments. */
export const assetKindEnum = pgEnum("asset_kind", ["image", "video", "audio", "document", "other"]);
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
export const channelEnum = pgEnum("channel", ["instagram", "whatsapp", "telegram", "email", "sms", "phone", "web", "altegio", "meta_lead", "messenger"]);
export const convStatusEnum = pgEnum("conv_status", ["open", "pending", "closed"]);
export const msgDirEnum = pgEnum("msg_dir", ["in", "out", "note"]);
export const dealStatusEnum = pgEnum("deal_status", ["open", "won", "lost"]);
export const orderKindEnum = pgEnum("order_kind", ["cleaning", "sewing"]);
export const orderStageEnum = pgEnum("order_stage", [
  "new", "measure", "quote", "prepaid", "pickup", "in_work", "ready", "delivery", "done", "cancelled",
]);
export const campaignStatusEnum = pgEnum("campaign_status", ["draft", "scheduled", "sending", "sent", "failed", "prepared"]);
export const hypothesisStatusEnum = pgEnum("hypothesis_status", ["idea", "hypothesis", "testing", "result", "decided"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull(),
  name: text("name").notNull().default(""),
  passwordHash: text("password_hash").notNull(),
  role: roleEnum("role").notNull().default("manager"),
  /** Job (D-42): drives the phone tab bar, «Сегодня» and the flag preset — not permissions. */
  job: text("job").$type<Job>().notNull().default("manager"),
  /** Businesses the user works in; the scope cookie is intersected with this on the server. */
  businesses: businessEnum("businesses").array().notNull().default(sql`'{polar,homestory}'::business[]`),
  canFinance: boolean("can_finance").notNull().default(false),
  canHealth: boolean("can_health").notNull().default(false),
  canExport: boolean("can_export").notNull().default(false),
  canApprove: boolean("can_approve").notNull().default(false),
  approveLimitCents: integer("approve_limit_cents"),
  telegramChatId: text("telegram_chat_id"),
  /** One-time code for «Привязать Telegram» (wave 1C), 10 minutes. */
  telegramLinkCode: text("telegram_link_code"),
  telegramLinkExpires: ts("telegram_link_expires"),
  /** instant | important | hourly */
  notifyMode: text("notify_mode").notNull().default("instant"),
  /** {from: "22:00", to: "08:00"} in Europe/Riga. */
  quietHours: jsonb("quiet_hours").$type<{ from: string; to: string } | null>(),
  /** 0058: section toggles. `allow` narrows the menu of the role (null = no narrowing); `grant` is the short list of sections the preset gives beyond the role (see can.ts). Owner ignores it. */
  sections: jsonb("sections").$type<{ allow: string[]; grant?: string[] } | null>(),
  locale: text("locale").notNull().default("ru"),
  /** S13 (волна 3): PIN для денежных решений в Telegram (scrypt `соль:хэш`; это не вход в панель и не 2FA). */
  tgPinHash: text("tg_pin_hash"),
  tgPinSetAt: ts("tg_pin_set_at"),
  /** Последний верный ввод PIN в чате: раз в 7 дней. */
  tgPinVerifiedAt: ts("tg_pin_verified_at"),
  tgPinFails: integer("tg_pin_fails").notNull().default(0),
  /** 5 ошибок подряд: ввод закрыт на 15 минут. */
  tgPinLockedUntil: ts("tg_pin_locked_until"),
  /** Deactivated users cannot sign in and their live sessions stop working immediately. */
  active: boolean("active").notNull().default(true),
  /** Версия входов: отключение (и повторное включение) увеличивает число, токены с другим числом перестают работать (0026). */
  sessionVersion: integer("session_version").notNull().default(0),
  /** Последний успешный вход (пароль и код, 0026). */
  lastLoginAt: ts("last_login_at"),
  /** Когда доступ закрыт и кем (0026); при возврате доступа обнуляется. */
  disabledAt: ts("disabled_at"),
  disabledBy: uuid("disabled_by"),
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
  // ---- wave 5 (package A): brand kit for content generation. Tone / forbidden claims above stay the source of truth.
  websiteUrl: text("website_url"),
  /** Main content language of the brand (lv | ru | en). */
  locale: text("locale"),
  /** { headingFont, bodyFont, titleScale… } — fonts from `brand_fonts` or the bundled OFL list. */
  typography: jsonb("typography").$type<Record<string, unknown>>().notNull().default({}),
  /** Extra kit assets: { logoLight?, logoDark?, patterns?: asset ids }. */
  kitAssets: jsonb("kit_assets").$type<Record<string, unknown>>().notNull().default({}),
  kitRules: text("kit_rules").notNull().default(""),
  about: text("about").notNull().default(""),
  nicheKeywords: jsonb("niche_keywords").$type<string[]>().notNull().default([]),
  /** Google Trends geo, e.g. «LV». */
  trendGeo: text("trend_geo").notNull().default("LV"),
  competitors: jsonb("competitors").$type<string[]>().notNull().default([]),
  /** Share design lessons with the other brand (Q5: off). */
  shareDesign: boolean("share_design").notNull().default(false),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Typed key/value settings (see lib/settings.ts). business = null means global. */
export const settings = pgTable("settings", {
  id: uuid("id").primaryKey().defaultRandom(),
  key: text("key").notNull(),
  business: text("business"),
  value: jsonb("value").$type<unknown>().notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("settings_key_idx").on(t.key, sql`coalesce(${t.business}, '')`)]);

export const telegramSessions = pgTable("telegram_sessions", {
  chatId: text("chat_id").primaryKey(),
  /** Assets collected since the last command (media groups arrive as separate updates). */
  pendingAssetIds: jsonb("pending_asset_ids").$type<string[]>().notNull().default([]),
  pendingBrief: text("pending_brief").notNull().default(""),
  /** When set, the next text/voice message is an edit instruction for this post. */
  editingPostId: uuid("editing_post_id"),
  lastMediaGroupId: text("last_media_group_id"),
  /** M1-6: pool materials of the LAST batch (for «Сделать пост из этого»); the keyboard of each batch is tied to its
   *  collection (`material_collections.pending_*`, 13 P2-15), these fields are only the chat's convenience copy. */
  pendingMaterialIds: jsonb("pending_material_ids").$type<string[]>().notNull().default([]),
  pendingBusiness: text("pending_business"),
  pendingPeople: text("pending_people"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export type Lang = "lv" | "ru" | "en";
export const JOBS = ["owner", "admin", "manager", "master", "smm"] as const;
export type Job = (typeof JOBS)[number];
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
  /**
   * Звук из библиотеки Instagram для Reels (Instagram Audio API, `audio_configuration` при публикации). Меняется отдельно от
   * видео и ничего не перерисовывает; схема и проверки — `content/publish/meta-audio.ts`.
   */
  metaAudio?: { id: string; title: string; artist?: string; type?: "music" | "original_sound"; audioVolume?: number; videoVolume?: number; fallbackWithoutAudio?: boolean };
  /**
   * Монтаж ИИ из видео в боте (`video-editor/auto.ts`): какие куски исходника оставить и куда смотреть при кадрировании 9:16.
   * Считается ПО ИСХОДНИКУ поста; когда у поста появляется готовый экспорт из редактора, поле снимается (`pushExportToPost`).
   */
  cut?: { segments: { start: number; end: number }[]; focusX: number; fit: "cover" | "blur" };
  /**
   * A Reels the machine made (plan idea, trend, occasion) whose video is still the shoot's source footage, only trimmed: not montaged (no cuts of
   * speech, captions, plates, music). Such a post is a draft, not «Готов», is not offered for approval and cannot be approved until the montage export
   * is attached (`pushExportToPost` renders it again without the flag). SA's plan Reels is a brief; the panel's is a brief plus footage and the same honesty.
   */
  needsMontage?: boolean;
  /** Reels cover variants made after the render (2–3, the person picks one; `content/reel-covers.ts`). */
  coverOptions?: { assetId: string; t: number; pos: "top" | "middle" | "bottom"; why?: string }[];
};

