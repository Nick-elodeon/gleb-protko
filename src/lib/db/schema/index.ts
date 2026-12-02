/**
 * Schema entry point. Each module owns one file (ROADMAP «Общие правила»); this file only re-exports.
 * `import { schema } from "@/lib/db"` and `import type { Task } from "@/lib/db/schema"` keep working.
 */
export * from "./core";
export * from "./crm";
export * from "./tasks";
export * from "./activity";
export * from "./engine";
export * from "./approvals";
export * from "./ai";
export * from "./lab";
export * from "./content";
export * from "./finance";
export * from "./public";
export * from "./metrics";
export * from "./feedback";
export * from "./consent";
export * from "./content-foundation";
export * from "./video";
export * from "./editor";
export * from "./money";
export * from "./data";
export * from "./bank";
export * from "./reports";
export * from "./pool";
export * from "./mkt";
export * from "./ads2";
export * from "./mkt-cards";
export * from "./ads-google";
export * from "./kw";
export * from "./ads-actions";
export * from "./ads-launch";
export * from "./competitors";
export * from "./ads-protect";
export * from "./tracking";
export * from "./team";
export * from "./migration";
export * from "./altegio";

import type { users, brand } from "./core";
import type { assets } from "./activity";
import type { posts, campaigns } from "./content";
import type { hypotheses } from "./lab";
import type { contacts, conversations, messages, deals, orders, quotes, priceItems, passes, bookings } from "./crm";
import type { tasks } from "./tasks";
import type { automations } from "./engine";
import type { payments } from "./finance";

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
export type Payment = typeof payments.$inferSelect;
export type Quote = typeof quotes.$inferSelect;
export type PriceItem = typeof priceItems.$inferSelect;
export type Pass = typeof passes.$inferSelect;
export type Booking = typeof bookings.$inferSelect;
export * from "./mkt-insights";
export * from "./ai-loop";
