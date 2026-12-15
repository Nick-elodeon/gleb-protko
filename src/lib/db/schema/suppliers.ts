/**
 * Suppliers of HomeStory blinds (0051): ZALUZI.LV (dborders.com) and Dextera (didmena.dextera.lt). Read-only price connectors:
 * the panel logs in with the owner's account and asks the supplier's own price calculator. Nothing here ever creates a cart, an
 * order or a claim at a supplier (src/lib/suppliers/*).
 *
 *  - supplier_accounts: one row per supplier — the login typed by the owner (company / login in `fields`, the password encrypted),
 *    the session (dborders JWT, Odoo session cookie) encrypted, status and the last check;
 *  - supplier_products: the catalog synced every night (and from a snapshot file): one row per configurable product;
 *  - supplier_price_cache: prices already asked (12 h fresh; older ones are the fallback when the supplier does not answer);
 *  - supplier_price_watch / supplier_price_changes: reference points re-priced every night, and what changed.
 */
import { pgTable, uuid, text, integer, jsonb, boolean, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";

export const SUPPLIERS = ["zaluzi", "dextera"] as const;
export type SupplierId = (typeof SUPPLIERS)[number];
export type SupplierStatus = "off" | "ok" | "error";
/** ANWIS is priced from its public price list (no login): its row in supplier_accounts keeps the nightly PDF check state. */
export type AnySupplier = SupplierId | "anwis";

export const supplierAccounts = pgTable("supplier_accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  supplier: text("supplier").$type<AnySupplier>().notNull(),
  /** Non-secret fields the owner typed: { company?, login }. */
  fields: jsonb("fields").$type<Record<string, string>>().notNull().default({}),
  /** The password: `encrypt()` with the kid in `secret_kid`; never returned to the browser. */
  secretCipher: text("secret_cipher"),
  secretKid: text("secret_kid"),
  /** The supplier's session (dborders JWT / Odoo session cookie), encrypted; `token_exp` — when it ends (null = unknown). */
  tokenCipher: text("token_cipher"),
  tokenKid: text("token_kid"),
  tokenExp: ts("token_exp"),
  status: text("status").$type<SupplierStatus>().notNull().default("off"),
  lastOkAt: ts("last_ok_at"),
  lastCheckAt: ts("last_check_at"),
  lastError: text("last_error"),
  /** A login failure was already told to the owner (one notification per failure streak). */
  errorNotifiedAt: ts("error_notified_at"),
  updatedBy: uuid("updated_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("supplier_accounts_supplier_idx").on(t.supplier)]);
export type SupplierAccount = typeof supplierAccounts.$inferSelect;

export const supplierProducts = pgTable("supplier_products", {
  id: uuid("id").primaryKey().defaultRandom(),
  supplier: text("supplier").$type<SupplierId>().notNull(),
  /** Stable key: dborders «<rwg>-<swg>-<type>-<subtype>», Dextera «t<product_template_id>». */
  key: text("key").notNull(),
  /** Product kind (dborders RWG text / Dextera category). */
  kind: text("kind").notNull().default(""),
  /** Path for the picker: [kind, system, type, subtype] / [category, product]. */
  path: jsonb("path").$type<string[]>().notNull().default([]),
  title: text("title").notNull().default(""),
  /** The configuration as the connector reads it (fields, options, colours / measures, selects, fabrics, limits). */
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  /** Snapshot prices (grids per colour / fabric group) imported from a crawl file: the fallback when live pricing is unavailable. */
  snapshot: jsonb("snapshot").$type<Record<string, unknown>>(),
  snapshotAt: ts("snapshot_at"),
  syncedAt: ts("synced_at"),
  removedAt: ts("removed_at"),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("supplier_products_key_idx").on(t.supplier, t.key), index("supplier_products_kind_idx").on(t.supplier, t.kind)]);
export type SupplierProduct = typeof supplierProducts.$inferSelect;

export const supplierPriceCache = pgTable("supplier_price_cache", {
  id: uuid("id").primaryKey().defaultRandom(),
  supplier: text("supplier").$type<SupplierId>().notNull(),
  productKey: text("product_key").notNull(),
  /** sha256 of the normalized choices (sorted field → value). */
  configHash: text("config_hash").notNull(),
  /** Size in millimetres (both suppliers; dborders asks cm, Dextera m). */
  wMm: integer("w_mm").notNull(),
  hMm: integer("h_mm").notNull(),
  /** Net purchase price, cents; null when the size is not allowed. */
  purchaseCents: integer("purchase_cents"),
  listCents: integer("list_cents"),
  allowed: boolean("allowed").notNull().default(true),
  fetchedAt: ts("fetched_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("supplier_price_cache_key_idx").on(t.supplier, t.productKey, t.configHash, t.wMm, t.hMm)]);

export const supplierPriceWatch = pgTable("supplier_price_watch", {
  id: uuid("id").primaryKey().defaultRandom(),
  supplier: text("supplier").$type<SupplierId>().notNull(),
  productKey: text("product_key").notNull(),
  /** Colour group (dborders) / fabric price group (Dextera, «84», «CONTRACT 90»); "" = the product's default. */
  groupKey: text("group_key").notNull().default(""),
  label: text("label").notNull().default(""),
  choices: jsonb("choices").$type<Record<string, string>>().notNull().default({}),
  wMm: integer("w_mm").notNull(),
  hMm: integer("h_mm").notNull(),
  lastCents: integer("last_cents"),
  lastAt: ts("last_at"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("supplier_price_watch_key_idx").on(t.supplier, t.productKey, t.groupKey)]);
export type SupplierPriceWatch = typeof supplierPriceWatch.$inferSelect;

export const supplierPriceChanges = pgTable("supplier_price_changes", {
  id: uuid("id").primaryKey().defaultRandom(),
  watchId: uuid("watch_id").notNull().references(() => supplierPriceWatch.id, { onDelete: "cascade" }),
  supplier: text("supplier").$type<SupplierId>().notNull(),
  productKey: text("product_key").notNull(),
  label: text("label").notNull().default(""),
  oldCents: integer("old_cents"),
  newCents: integer("new_cents"),
  at: ts("at").notNull().defaultNow(),
  /** Told to the owner in the nightly summary. */
  notifiedAt: ts("notified_at"),
}, (t) => [index("supplier_price_changes_at_idx").on(t.at)]);
