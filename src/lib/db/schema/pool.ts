import { pgTable, uuid, text, boolean, jsonb, integer, bigint, date, index, uniqueIndex, primaryKey } from "drizzle-orm/pg-core";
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
/** M1-6: whose photo it is. Owner decision 18.11: the owner shoots everything → `own` by default; a forward is `third_party`. */
export type MaterialRights = "own" | "client_ugc_permission" | "stock_licensed" | "third_party" | "unknown";
export type MaterialAuthorKind = "owner" | "staff" | "client" | "stock" | "external";
export type MaterialIngestState = "queued" | "fetching" | "processing" | "done" | "failed";
export type MaterialSourceState = "live" | "moved_out" | "deleted" | "access_lost";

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
  // ---- M1-6 (06-material-pool C1): ADD COLUMN only.
  /** Text materials (`kind=text`): the note itself. */
  body: text("body"),
  title: text("title"),
  /** The person's own tags; a re-run of the AI never touches them. */
  tagsManual: jsonb("tags_manual").$type<string[]>().notNull().default([]),
  season: text("season"),
  /** vertical (9:16) | portrait (4:5) | square | landscape. */
  orientation: text("orientation"),
  rights: text("rights").$type<MaterialRights>().notNull().default("own"),
  authorKind: text("author_kind").$type<MaterialAuthorKind>().notNull().default("owner"),
  /** Forwards: the name of the source channel / person. */
  authorLabel: text("author_label"),
  rightsUntil: date("rights_until", { mode: "string" }),
  /** The owner confirmed the rights of a forward / unknown source (blocker removed). */
  rightsConfirmedBy: uuid("rights_confirmed_by"),
  rightsConfirmedAt: ts("rights_confirmed_at"),
  /** Why the material is on `hold` (revoked consent, owner's decision…): shown on the card. */
  holdReason: text("hold_reason"),
  ingestState: text("ingest_state").$type<MaterialIngestState>().notNull().default("done"),
  ingestError: text("ingest_error"),
  sourceState: text("source_state").$type<MaterialSourceState>().notNull().default("live"),
  /** Denormalised from `material_usages` (same transaction). */
  usesCount: integer("uses_count").notNull().default(0),
  lastUsedAt: ts("last_used_at"),
  /** dHash 64 bit (M2 fills it; the column and index exist from M1 so M2 adds no migration for it). */
  phash: bigint("phash", { mode: "bigint" }),
  /** Computed: readiness ≥ 80, rights usable, no blockers (M2 sets the score; M1 sets it from blockers only). */
  adReady: boolean("ad_ready").notNull().default(false),
  /**
   * A working file the panel made itself (b-roll cut, montage frame sheet, assembled draft source, remix render, montage export).
   * The row only carries the file's privacy/rights marks for the AI gate and `/api/pool/[id]`; it is never a library item: «Материалы»,
   * pickers, counts and auto-picks skip it (owner 08.12: one uploaded file must stay one file in the library).
   */
  internal: boolean("internal").notNull().default(false),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
  deletedAt: ts("deleted_at"),
}, (t) => [
  index("material_items_biz_state_idx").on(t.business, t.state, sql`${t.capturedAt} desc`, t.id),
  index("material_items_asset_idx").on(t.assetId),
  index("material_items_source_idx").on(t.sourceKind, t.sourceState),
  index("material_items_tags_ai_gin").using("gin", t.tagsAi),
  index("material_items_tags_manual_gin").using("gin", t.tagsManual),
  index("material_items_phash_idx").on(t.phash),
]);
export type MaterialItem = typeof materialItems.$inferSelect;


/** Where a material is used: a post (source / slide background / cover / reel clip) or an ad (`ad_creative`, M3 fills `ad_object_id`). */
export type UsageRole = "source" | "slide_bg" | "cover" | "reel_clip" | "ad_creative";
export const materialUsages = pgTable("material_usages", {
  id: uuid("id").primaryKey().defaultRandom(),
  materialId: uuid("material_id").notNull(),
  assetId: uuid("asset_id"),
  postId: uuid("post_id"),
  role: text("role").$type<UsageRole>().notNull(),
  slideIndex: integer("slide_index"),
  adObjectId: uuid("ad_object_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
  publishedAt: ts("published_at"),
}, (t) => [
  index("material_usages_material_idx").on(t.materialId),
  index("material_usages_post_idx").on(t.postId),
  uniqueIndex("material_usages_post_uq").on(t.postId, t.materialId, t.role, sql`coalesce(${t.slideIndex}, -1)`).where(sql`${t.postId} is not null`),
  uniqueIndex("material_usages_ad_uq").on(t.adObjectId, t.materialId).where(sql`${t.adObjectId} is not null`),
]);
export type MaterialUsage = typeof materialUsages.$inferSelect;

/**
 * «Съёмки» (06 C1): a Telegram album (`source_ref = tg:<chat>:mg:<media_group_id>`), a burst of single files (60 s window,
 * `tg:<chat>:win:<first message id>`) or a manual set. `people_ok` is the owner's one-tap mark «люди согласны» (organic only:
 * it creates `material_consents` rows with scope `photo_organic`, basis `verbal_logged`; it never opens AI and never covers ads).
 * `pending_business` / `pending_people` are the answers of the bot keyboard of THIS batch (not of the chat: 13 P2-15).
 */
export type CollectionKind = "shoot" | "campaign" | "season" | "manual" | "auto_batch";
export const materialCollections = pgTable("material_collections", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business"),
  kind: text("kind").$type<CollectionKind>().notNull().default("auto_batch"),
  title: text("title").notNull().default(""),
  note: text("note"),
  shotOn: date("shot_on", { mode: "string" }),
  consentScope: text("consent_scope"),
  consentNote: text("consent_note"),
  sourceRef: text("source_ref"),
  chatId: text("chat_id"),
  peopleOk: boolean("people_ok").notNull().default(false),
  peopleOkBy: uuid("people_ok_by"),
  peopleOkAt: ts("people_ok_at"),
  pendingBusiness: text("pending_business"),
  pendingPeople: text("pending_people"),
  /** Message of the bot with the keyboard (the buttons are tied to the batch, 13 P2-15). */
  promptMessageId: bigint("prompt_message_id", { mode: "number" }),
  summarySentAt: ts("summary_sent_at"),
  lastItemAt: ts("last_item_at").notNull().defaultNow(),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  // ---- 0025 (П8, фото → пост): задача `pool-propose` после тишины берёт пачку один раз
  /** Когда пачка ушла в «Пост из фото» (null — ещё не предлагали). */
  proposedAt: ts("proposed_at"),
  /** ai_proposals.id предложения «Опубликовать» из этой пачки. */
  proposalId: uuid("proposal_id"),
  /** posts.id черновика из этой пачки. */
  postId: uuid("post_id"),
}, (t) => [
  index("material_collections_propose_idx").on(t.lastItemAt).where(sql`${t.proposedAt} is null`),
  uniqueIndex("material_collections_source_ref_uq").on(t.sourceRef).where(sql`${t.sourceRef} is not null`),
  index("material_collections_biz_idx").on(t.business, t.createdAt.desc()),
]);
export type MaterialCollection = typeof materialCollections.$inferSelect;

export const materialCollectionItems = pgTable("material_collection_items", {
  collectionId: uuid("collection_id").notNull(),
  materialId: uuid("material_id").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.collectionId, t.materialId] }), index("material_collection_items_material_idx").on(t.materialId)]);

/**
 * Idempotency of Telegram intake (`external_id` = `file_unique_id`, stable between bots and time). A repeated delivery of the
 * same file never makes a second material. Telegram only: `source_id` stays null (no Drive in M1).
 */
export type SourceFileState = "queued" | "fetching" | "live" | "duplicate" | "failed" | "skipped";
export const materialSourceFiles = pgTable("material_source_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  sourceId: uuid("source_id"),
  sourceKind: text("source_kind").$type<MaterialSourceKind>().notNull().default("telegram"),
  externalId: text("external_id").notNull(),
  externalRevision: text("external_revision"),
  name: text("name"),
  mime: text("mime"),
  size: bigint("size", { mode: "number" }),
  materialId: uuid("material_id"),
  state: text("state").$type<SourceFileState>().notNull().default("queued"),
  skipReason: text("skip_reason"),
  /** Telegram context of the message (the worker answers in this chat; the keyboard belongs to this batch). */
  chatId: text("chat_id"),
  messageId: bigint("message_id", { mode: "number" }),
  collectionId: uuid("collection_id"),
  /** The Telegram `file_id` (valid for downloads by this bot) and the way the file came («как фото» = compressed). */
  fileId: text("file_id"),
  compressed: boolean("compressed").notNull().default(false),
  /** JSON of what the worker needs (caption, forward origin, sender, message date…). */
  meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
  attempts: integer("attempts").notNull().default(0),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("material_source_files_uq").on(sql`coalesce(${t.sourceId}, '00000000-0000-0000-0000-000000000000'::uuid)`, t.externalId),
  index("material_source_files_collection_idx").on(t.collectionId, t.state),
  index("material_source_files_material_idx").on(t.materialId),
]);
export type MaterialSourceFile = typeof materialSourceFiles.$inferSelect;

/**
 * Consents by purpose (M1-11; 11-legal §1.4). One row per (material, scope, person or group mark).
 *  - `photo_organic` + `verbal_logged`: the owner's quick mark of a shoot (no person is named, `contact_id` and
 *    `consent_record_id` are null): enough only for organic posts, never for ads;
 *  - `photo_paid_ads` + `written_form` | `online_checkbox`: a person's own consent (`contact_id`, `consent_record_id` → the journal);
 *  - `ai_processing`: separate, off by default.
 * Revoking sets `revoked_at` (the row stays: proof) and moves the material to `hold`.
 */
export type MaterialConsentScope = "photo_organic" | "photo_paid_ads" | "ai_processing";
export type MaterialConsentBasis = "verbal_logged" | "written_form" | "online_checkbox";
export const materialConsents = pgTable("material_consents", {
  id: uuid("id").primaryKey().defaultRandom(),
  materialId: uuid("material_id").notNull(),
  collectionId: uuid("collection_id"),
  consentRecordId: uuid("consent_record_id"),
  contactId: uuid("contact_id"),
  scope: text("scope").$type<MaterialConsentScope>().notNull(),
  basis: text("basis").$type<MaterialConsentBasis>().notNull(),
  /** Version of the sign / announcement / consent text shown (`sign:v1`, `paid-ads:v1`). */
  policyVersion: text("policy_version").notNull(),
  obtainedBy: uuid("obtained_by"),
  obtainedAt: ts("obtained_at").notNull().defaultNow(),
  /** obtained_at + 24 months (11 §1.4 p.7). */
  validUntil: ts("valid_until").notNull(),
  /** A parent / guardian gave it for a minor (written or online only). */
  guardian: boolean("guardian").notNull().default(false),
  revokedAt: ts("revoked_at"),
  revokedBy: text("revoked_by"),
  revokeReason: text("revoke_reason"),
  renewalNotifiedAt: ts("renewal_notified_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("material_consents_material_idx").on(t.materialId, t.scope),
  index("material_consents_contact_idx").on(t.contactId),
  index("material_consents_collection_idx").on(t.collectionId),
]);
export type MaterialConsent = typeof materialConsents.$inferSelect;
