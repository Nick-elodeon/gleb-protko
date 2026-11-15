/** Engine: legacy automations, inbound webhooks, domain events (wave 2: automation_rules, automation_runs, approvals). */
import {
  pgTable, uuid, text, integer, jsonb, boolean, uniqueIndex, index, bigserial, bigint, smallint,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { ts } from "./_helpers";
import { businessEnum, channelEnum } from "./core";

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

/**
 * Transactional outbox of domain events (SPEC §4.4, §5). Written by emit(tx, …) in the producer's transaction.
 * Wave 0–1: write only. Wave 2: the engine dispatcher reads rows with dispatched_at/failed_at null. Kept 90 days.
 */
export const domainEvents = pgTable("domain_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  name: text("name").notNull(),
  v: smallint("v").notNull().default(1),
  entityType: text("entity_type"),
  entityId: text("entity_id"),
  business: businessEnum("business"),
  actorKind: text("actor_kind").notNull().default("system"),
  actorId: text("actor_id"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  correlationId: uuid("correlation_id"),
  causationId: bigint("causation_id", { mode: "number" }),
  depth: smallint("depth").notNull().default(0),
  dedupeKey: text("dedupe_key"),
  occurredAt: ts("occurred_at").notNull().defaultNow(),
  dispatchedAt: ts("dispatched_at"),
  attempts: smallint("attempts").notNull().default(0),
  error: text("error"),
  failedAt: ts("failed_at"),
}, (t) => [
  index("domain_events_pending_idx").on(t.id).where(sql`${t.dispatchedAt} is null and ${t.failedAt} is null`),
  index("domain_events_entity_idx").on(t.entityType, t.entityId, t.occurredAt),
  uniqueIndex("domain_events_dedupe_idx").on(t.dedupeKey).where(sql`${t.dedupeKey} is not null`),
]);
