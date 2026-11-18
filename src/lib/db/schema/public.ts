/**
 * Client and public zone (wave 4, package 4-0; SPEC §4.9, §9.5, D-44).
 *
 * - `client_links` — one table for every client link (quote, order, measure, feedback, waiver, book). The token is shown
 *   once (in the URL) and never stored: only `token_hash` = sha256(token). Service: `src/lib/links`.
 * - `rate_limits` — sliding-window counters by key (ip-hash + route, user id…), used by public POSTs and the login.
 * - `user_totp`, `user_backup_codes` — owner 2FA (RFC 6238); the secret is encrypted like the AI key (`encrypt()` + kid).
 *
 * 4B/4C add `feedback`, `consent_records`, `waivers` here.
 */
import { pgTable, uuid, text, integer, jsonb, bigint, primaryKey, index } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

export const LINK_PURPOSES = ["quote", "order", "measure", "feedback", "waiver", "book", "invoice", "photo_consent"] as const;
export type LinkPurpose = (typeof LINK_PURPOSES)[number];

export const clientLinks = pgTable("client_links", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** sha256(token) hex. The token itself is never stored or logged. */
  tokenHash: text("token_hash").notNull().unique(),
  purpose: text("purpose").$type<LinkPurpose>().notNull(),
  /** Entity registry type + id (src/lib/entities.ts). */
  refType: text("ref_type").notNull(),
  refId: text("ref_id").notNull(),
  business: businessEnum("business"),
  contactId: uuid("contact_id"),
  /** Language of the page for the client (ru now; lv/en later). */
  lang: text("lang").notNull().default("ru"),
  /** Purpose-specific extras (quote version, form version…). No C3 data here. */
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  expiresAt: ts("expires_at"),
  revokedAt: ts("revoked_at"),
  revokedBy: uuid("revoked_by"),
  firstSeenAt: ts("first_seen_at"),
  lastSeenAt: ts("last_seen_at"),
  /** Counted opens (a reload within 10 minutes is not a new open). */
  views: integer("views").notNull().default(0),
  submits: integer("submits").notNull().default(0),
  lastSubmitAt: ts("last_submit_at"),
  createdBy: uuid("created_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [
  index("client_links_ref_idx").on(t.refType, t.refId),
  index("client_links_contact_idx").on(t.contactId).where(sql`${t.contactId} is not null`),
]);

/** Sliding window by buckets: one row per (key, bucket start). Old buckets are swept by the service. */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").notNull(),
  windowStart: ts("window_start").notNull(),
  count: integer("count").notNull().default(0),
}, (t) => [
  primaryKey({ columns: [t.key, t.windowStart] }),
  index("rate_limits_window_idx").on(t.windowStart),
]);

/** One row per user with 2FA (enabled or being set up). */
export const userTotp = pgTable("user_totp", {
  userId: uuid("user_id").primaryKey(),
  /** encrypt(base32 secret); null until confirmed. */
  secretCipher: text("secret_cipher"),
  /** Setup in progress: secret shown as QR, not yet confirmed by a code. */
  pendingCipher: text("pending_cipher"),
  pendingAt: ts("pending_at"),
  kid: text("kid"),
  enabledAt: ts("enabled_at"),
  /** Last accepted 30-second step: the same code cannot be used twice. */
  lastStep: bigint("last_step", { mode: "number" }),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const userBackupCodes = pgTable("user_backup_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  /** scrypt: `salt:hash` (hex). */
  codeHash: text("code_hash").notNull(),
  usedAt: ts("used_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [index("user_backup_codes_user_idx").on(t.userId)]);

export type ClientLink = typeof clientLinks.$inferSelect;
