/**
 * Запуск рекламы из панели (перенос из Social Assist, `docs/ads-autopilot/PLAN.md` W5/W6 там; migration `0032_ads_launch`).
 * `ads_launches`: ОДНА строка на одну новую кампанию Meta (кампания → группа → креатив → объявление). Две ступени, каждая через «Решения»:
 *   1. `ads.create` — создать всё НА ПАУЗЕ (денег не тратит). Статусы: draft → pending_create → creating → created | create_failed | create_unknown.
 *   2. `ads.launch` — включить (тратит деньги до «потолка» этой кампании). created → pending_launch → launching → active | launch_failed | launch_unknown.
 *   `paused` — поставлено на паузу из панели после запуска; `cancelled` — отозвано до создания.
 * `spec` — что именно создаём (текст, ссылка с UTM, картинка, аудитория, бюджет, даты); `spec_hash` меняется при любой правке и делает
 * ждущее решение «Устаревшим». `steps` — журнал вызовов (что создано, какой ответ), без ключей доступа. Ничего не повторяется само.
 */
import { pgTable, uuid, text, integer, jsonb, boolean, uniqueIndex, index } from "drizzle-orm/pg-core";
import { businessEnum } from "./core";
import { ts } from "./_helpers";

export const ADS_LAUNCH_STATUSES = [
  "draft", "pending_create", "creating", "created", "create_failed", "create_unknown",
  "pending_launch", "launching", "active", "launch_failed", "launch_unknown", "paused", "cancelled",
] as const;
export type AdsLaunchStatus = (typeof ADS_LAUNCH_STATUSES)[number];
export type AdsLaunchObjective = "traffic" | "awareness";
export type AdsLaunchCta = "LEARN_MORE" | "BOOK_NOW" | "SIGN_UP" | "CONTACT_US" | "SHOP_NOW";

/** What is created. Money in 1/100 of the cabinet currency (EUR only: caps are in EUR). */
export type AdsLaunchSpec = {
  objective: AdsLaunchObjective;
  campaignName: string;
  /** Creative */
  primaryText: string;
  headline: string;
  description: string;
  cta: AdsLaunchCta;
  /** Final link with UTM (https). */
  link: string;
  /** Picture of the ad (an image asset of the post). */
  imageAssetId: string;
  /** Facebook page / Instagram account of THIS business (social_connections). */
  pageId: string;
  instagramUserId: string | null;
  /** Audience */
  countries: string[];
  /** A circle around a point instead of whole countries (km). */
  radius: { lat: number; lng: number; km: number; label: string } | null;
  ageMin: number;
  ageMax: number;
  genders: ("male" | "female")[];
  /** Money and dates (YYYY-MM-DD, Riga time; the end day is included). */
  dailyBudgetCents: number;
  startDate: string;
  endDate: string;
  /** EU DSA: who the ad is about and who pays (filled by a person, never guessed). */
  beneficiary: string;
  payer: string;
};

export type AdsLaunchStep = { at: string; step: string; ok: boolean; id?: string | null; message?: string | null; requestId?: string | null };

export const adsLaunches = pgTable("ads_launches", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  platform: text("platform").$type<"meta">().notNull().default("meta"),
  /** `act_…` of the cabinet bound to this business. */
  accountId: text("account_id").notNull(),
  draftId: uuid("draft_id"),
  postId: uuid("post_id"),
  status: text("status").$type<AdsLaunchStatus>().notNull().default("draft"),
  spec: jsonb("spec").$type<AdsLaunchSpec>().notNull(),
  specHash: text("spec_hash").notNull(),
  /** A test launch: a test cabinet, or ≤ 5 €/day on a cabinet in the «Только тест» mode. */
  isTest: boolean("is_test").notNull().default(false),
  /** Max spend of the whole run (daily × days), what the approval shows. */
  maxSpendCents: integer("max_spend_cents").notNull().default(0),
  campaignId: text("campaign_id"),
  adsetId: text("adset_id"),
  creativeId: text("creative_id"),
  adId: text("ad_id"),
  imageHash: text("image_hash"),
  createApprovalId: uuid("create_approval_id"),
  launchApprovalId: uuid("launch_approval_id"),
  steps: jsonb("steps").$type<AdsLaunchStep[]>().notNull().default([]),
  errorRedacted: text("error_redacted"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  createdInCabinetAt: ts("created_in_cabinet_at"),
  launchedAt: ts("launched_at"),
  pausedAt: ts("paused_at"),
}, (t) => [
  index("ads_launches_biz_idx").on(t.business, t.status, t.updatedAt),
  uniqueIndex("ads_launches_campaign_idx").on(t.platform, t.campaignId),
]);
export type AdsLaunch = typeof adsLaunches.$inferSelect;
