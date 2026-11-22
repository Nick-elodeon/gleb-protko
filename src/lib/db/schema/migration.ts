/**
 * 0028 (перенос из Bitrix24, позже Altegio): внешние ID, сырой архив, воронки как справочник, история стадий, компании,
 * свои поля, зашифрованные чувствительные значения, товарные строки сделки.
 *
 * Правило: импорт пишет напрямую в таблицы, не через сервисы панели (никаких событий, правил, уведомлений, ИИ).
 */
import { pgTable, uuid, text, integer, jsonb, boolean, numeric, index, uniqueIndex, primaryKey } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { businessEnum } from "./core";

/** Внешний ID → наша запись. Повторный импорт находит запись здесь и обновляет её, а не создаёт вторую. */
export const externalRefs = pgTable("external_refs", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** bitrix | altegio */
  system: text("system").notNull(),
  /** user | status | category | contact | company | lead | deal | product | productSection | activity | comment | smartItem … */
  kind: text("kind").notNull(),
  externalId: text("external_id").notNull(),
  /** Таблица панели, куда легла запись (null — только архив). */
  localTable: text("local_table"),
  localId: uuid("local_id"),
  /** sha256 сырого объекта: тот же хэш — запись не трогаем. */
  hash: text("hash"),
  syncedAt: ts("synced_at").notNull().defaultNow(),
}, (t) => [
  uniqueIndex("external_refs_key_idx").on(t.system, t.kind, t.externalId),
  index("external_refs_local_idx").on(t.localTable, t.localId),
]);
export type ExternalRef = typeof externalRefs.$inferSelect;

/** Сырой объект источника: ничего не теряем, даже поля без места в интерфейсе. Чувствительные значения здесь заменены пометкой. */
export const sourceArchive = pgTable("source_archive", {
  id: uuid("id").primaryKey().defaultRandom(),
  system: text("system").notNull(),
  kind: text("kind").notNull(),
  externalId: text("external_id").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  importedAt: ts("imported_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("source_archive_key_idx").on(t.system, t.kind, t.externalId)]);

export const STAGE_SEMANTICS = ["process", "won", "lost"] as const;
export type StageSemantics = (typeof STAGE_SEMANTICS)[number];

/** Воронки сделок. `source = 'system'` — встроенные воронки панели (подписи из словаря), `bitrix` — перенесённые. */
export const pipelines = pgTable("pipelines", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  key: text("key").notNull(),
  name: text("name").notNull(),
  sort: integer("sort").notNull().default(0),
  source: text("source").notNull().default("system"),
  createdAt: ts("created_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("pipelines_key_idx").on(t.business, t.key)]);
export type PipelineRow = typeof pipelines.$inferSelect;

export const pipelineStages = pgTable("pipeline_stages", {
  id: uuid("id").primaryKey().defaultRandom(),
  pipelineId: uuid("pipeline_id").notNull(),
  /** Ключ этапа без «:» (сделка хранит `<ключ воронки>:<ключ этапа>`). */
  key: text("key").notNull(),
  name: text("name").notNull(),
  sort: integer("sort").notNull().default(0),
  semantics: text("semantics").$type<StageSemantics>().notNull().default("process"),
  color: text("color"),
}, (t) => [uniqueIndex("pipeline_stages_key_idx").on(t.pipelineId, t.key)]);
export type PipelineStageRow = typeof pipelineStages.$inferSelect;

/** Сколько сделка просидела на этапе. При импорте — текущий этап с датой перехода. */
export const dealStageHistory = pgTable("deal_stage_history", {
  id: uuid("id").primaryKey().defaultRandom(),
  dealId: uuid("deal_id").notNull(),
  fromStage: text("from_stage"),
  toStage: text("to_stage").notNull(),
  at: ts("at").notNull(),
  actor: text("actor").notNull().default("system"),
  /** panel | bitrix */
  source: text("source").notNull().default("panel"),
}, (t) => [index("deal_stage_history_deal_idx").on(t.dealId, t.at)]);

/** Компании (B2B, дизайнеры) и реквизиты для счетов. Номер счёта — только зашифрованно. */
export const companies = pgTable("companies", {
  id: uuid("id").primaryKey().defaultRandom(),
  business: businessEnum("business").notNull(),
  name: text("name").notNull().default(""),
  /** Номер PVN / регистрационный номер. */
  regNo: text("reg_no"),
  legalAddress: text("legal_address"),
  bank: text("bank"),
  /** Номер банковского счёта (IBAN), AES-GCM (src/lib/crypto.ts). */
  accountEnc: text("account_enc"),
  accountKid: text("account_kid"),
  phone: text("phone"),
  email: text("email"),
  ownerId: uuid("owner_id"),
  custom: jsonb("custom").$type<CustomValues>().notNull().default({}),
  externalSystem: text("external_system"),
  createdAt: ts("created_at").notNull().defaultNow(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [index("companies_biz_idx").on(t.business, t.name)]);
export type Company = typeof companies.$inferSelect;

export const contactCompanies = pgTable("contact_companies", {
  contactId: uuid("contact_id").notNull(),
  companyId: uuid("company_id").notNull(),
}, (t) => [primaryKey({ columns: [t.contactId, t.companyId] }), index("contact_companies_company_idx").on(t.companyId)]);

/** Описание своих полей источника (подпись, тип, варианты списка). `sensitive` — значение только зашифрованно. */
export const customFieldDefs = pgTable("custom_field_defs", {
  id: uuid("id").primaryKey().defaultRandom(),
  system: text("system").notNull(),
  /** deal | lead | contact | company */
  entity: text("entity").notNull(),
  code: text("code").notNull(),
  label: text("label").notNull().default(""),
  type: text("type").notNull().default("string"),
  multiple: boolean("multiple").notNull().default(false),
  /** Варианты списка: id → подпись. */
  items: jsonb("items").$type<Record<string, string>>().notNull().default({}),
  sensitive: boolean("sensitive").notNull().default(false),
  /** Служебное или мусорное поле: в карточке только в свёрнутом «Все поля из Bitrix». */
  service: boolean("service").notNull().default(false),
  sort: integer("sort").notNull().default(0),
}, (t) => [uniqueIndex("custom_field_defs_key_idx").on(t.system, t.entity, t.code)]);
export type CustomFieldDef = typeof customFieldDefs.$inferSelect;

/** Значение своего поля в карточке. Чувствительное — без значения (оно в `sensitive_values`). */
export type CustomValue = {
  label: string;
  type: string;
  value?: string | number | boolean | string[] | { cents: number; currency: string } | { files: { id: string; name?: string; url?: string }[] } | null;
  sensitive?: true;
  service?: boolean;
};
export type CustomValues = Record<string, CustomValue>;

/** Персональный код, паспортные данные, номер счёта: шифротекст + kid. В списки, выгрузки и ИИ не попадает. */
export const sensitiveValues = pgTable("sensitive_values", {
  id: uuid("id").primaryKey().defaultRandom(),
  entityType: text("entity_type").notNull(),
  entityId: uuid("entity_id").notNull(),
  field: text("field").notNull(),
  label: text("label").notNull().default(""),
  cipher: text("cipher").notNull(),
  kid: text("kid").notNull(),
  updatedAt: ts("updated_at").notNull().defaultNow(),
}, (t) => [uniqueIndex("sensitive_values_key_idx").on(t.entityType, t.entityId, t.field)]);

/** Товарные строки сделки (из Bitrix: crm.deal.productrows.get). Цена — за единицу с налогом и скидкой, в центах. */
export const dealProductRows = pgTable("deal_product_rows", {
  id: uuid("id").primaryKey().defaultRandom(),
  dealId: uuid("deal_id").notNull(),
  externalId: text("external_id"),
  productExternalId: text("product_external_id"),
  name: text("name").notNull().default(""),
  quantity: numeric("quantity", { precision: 14, scale: 4 }).notNull().default("1"),
  unit: text("unit").notNull().default(""),
  priceCents: integer("price_cents").notNull().default(0),
  discountCents: integer("discount_cents").notNull().default(0),
  taxRate: numeric("tax_rate", { precision: 5, scale: 2 }),
  taxIncluded: boolean("tax_included").notNull().default(true),
  sort: integer("sort").notNull().default(0),
}, (t) => [index("deal_product_rows_deal_idx").on(t.dealId, t.sort)]);
export type DealProductRow = typeof dealProductRows.$inferSelect;

/** Таблицы 0028 (список очистки тестов). */
export const MIGRATION_TABLES = [
  "external_refs", "source_archive", "pipelines", "pipeline_stages", "deal_stage_history", "companies", "contact_companies",
  "custom_field_defs", "sensitive_values", "deal_product_rows",
] as const;
