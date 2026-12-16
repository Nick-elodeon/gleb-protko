/** 0058 «Команда и уведомления»: рабочие часы и отпуск человека, подписки браузера/телефона на push. */
import { pgTable, uuid, text, jsonb, integer, index, uniqueIndex } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";
import { users } from "./core";

export type WeekDay = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
/** [from, to] «HH:MM» in Europe/Riga; `to` <= `from` means the shift ends the next day (night). null = day off. */
export type ShiftWeek = Partial<Record<WeekDay, [string, string] | null>>;
export type Vacation = { from: string; to: string };

/** One row per person who has own hours or a vacation. No row = «как у бизнеса». */
export const userShift = pgTable("user_shift", {
  userId: uuid("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
  /** business — hours of the person's businesses; own — `week`. */
  mode: text("mode").$type<"business" | "own">().notNull().default("business"),
  week: jsonb("week").$type<ShiftWeek>().notNull().default({}),
  /** Inclusive local dates `YYYY-MM-DD`. */
  vacations: jsonb("vacations").$type<Vacation[]>().notNull().default([]),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text("endpoint").notNull(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent").notNull().default(""),
  failCount: integer("fail_count").notNull().default(0),
  createdAt: ts("created_at").notNull().defaultNow(),
  lastOkAt: ts("last_ok_at"),
}, (t) => [
  uniqueIndex("push_subscriptions_endpoint_idx").on(t.endpoint),
  index("push_subscriptions_user_idx").on(t.userId),
]);
export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;
