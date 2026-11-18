/**
 * Consents and health questionnaire (wave 4, package 4C; SPEC §4.9, D-46, D-47).
 *
 * - `consent_records` — the single append-only journal of consents (D-47). Granting and withdrawing are new rows; the latest row
 *   per (contact, purpose) is the state. `contacts.consent` stays as a cache for segmentation, recomputed in the same transaction
 *   (src/lib/consent).
 * - `waivers` — the health questionnaire (D-46, Q10): version, signature (name + time + ip hash), deterministic result
 *   ok | needs_review | blocked. Only the items answered «yes» are stored, JSON-encrypted with `encrypt()` (class C3);
 *   when every answer is «no» nothing but the confirmation is stored. Staff see only the badge (src/lib/health).
 *   The AI gateway never receives this table (class C3, tests/w4c-ai-block.test.ts).
 */
import { pgTable, uuid, text, jsonb, date, index } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";

export const CONSENT_PURPOSES = [
  "marketing_whatsapp", "marketing_email", "marketing_sms", "marketing_telegram", "marketing_instagram",
  "data_processing", "health_data", "photo_work", "photo_portfolio", "photo_social", "ai_processing",
  // M1-11 (11-legal §1.4): a person's consent for their image by purpose. `photo_organic` — posts, site; `photo_paid_ads` — paid ads.
  "photo_organic", "photo_paid_ads",
  // M6 (11-legal §4.3 п.4, MARKETING-PLAN G.7): transfer of hashed contact data / click ids to Meta and Google for ad measurement. A separate
  // unticked checkbox on the forms (LV/RU/EN); without it (or a granted `ad_user_data` on the touch) no conversion leaves the panel.
  "ad_matching",
] as const;
export type ConsentPurpose = (typeof CONSENT_PURPOSES)[number];
/** `web_banner` (M6): the cookie banner (CMP) of a site, recorded with the lead. */
export const CONSENT_SOURCES = ["form", "chat", "staff", "link", "import", "web_banner"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];
export type ConsentStatus = "granted" | "withdrawn";

export const consentRecords = pgTable("consent_records", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull(),
  purpose: text("purpose").$type<ConsentPurpose>().notNull(),
  status: text("status").$type<ConsentStatus>().notNull(),
  /** whatsapp | email | sms | telegram | instagram | web | in_person | phone … where the consent was given or withdrawn. */
  channel: text("channel"),
  source: text("source").$type<ConsentSource>().notNull(),
  /** Version of the text the person agreed to (`waiver:v1-draft`, `book:v1`, …). */
  textVersion: text("text_version"),
  /** Quote / screenshot note / ip_hash. Never health answers. */
  evidence: jsonb("evidence").$type<Record<string, unknown>>().notNull().default({}),
  actorId: text("actor_id"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("consent_records_contact_idx").on(t.contactId, t.purpose, t.createdAt.desc())]);

export type WaiverResult = "ok" | "needs_review" | "blocked";
export type WaiverDecision = "allowed" | "denied";

export const waivers = pgTable("waivers", {
  id: uuid("id").primaryKey().defaultRandom(),
  contactId: uuid("contact_id").notNull(),
  /** The visit the link was issued for (bookings.id is text), if any. */
  bookingId: text("booking_id"),
  /** Text version of the questionnaire in `src/lib/health/waiver-text.ts`. */
  version: text("version").notNull(),
  lang: text("lang").notNull().default("ru"),
  /** encrypt(JSON {items: string[], note?: string}) — only the items answered «yes»; null when everything is «no» (C3). */
  flaggedItems: text("flagged_items"),
  /** Fingerprint of the encryption key (same scheme as the AI key). */
  kid: text("kid"),
  result: text("result").$type<WaiverResult>().notNull(),
  signedName: text("signed_name"),
  signedAt: ts("signed_at").notNull().defaultNow(),
  /** Pseudonymous ip (no raw ip anywhere). */
  ipHash: text("ip_hash"),
  /** consent_records row (purpose health_data) given with the signature. */
  consentId: uuid("consent_id"),
  /** Signature date + 12 months. */
  validUntil: date("valid_until").notNull(),
  reviewedBy: uuid("reviewed_by"),
  reviewedAt: ts("reviewed_at"),
  /** Human decision for needs_review / blocked. */
  decision: text("decision").$type<WaiverDecision>(),
  /** encrypt(owner's note) — C3. */
  reviewNoteEnc: text("review_note_enc"),
  /** Retention (12 months after the last visit): details, name and ip hash are wiped; the fact of confirmation stays. */
  purgedAt: ts("purged_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("waivers_contact_idx").on(t.contactId, t.signedAt.desc())]);

export type ConsentRecord = typeof consentRecords.$inferSelect;
export type Waiver = typeof waivers.$inferSelect;
