ALTER TYPE "public"."campaign_status" ADD VALUE 'prepared';--> statement-breakpoint
CREATE TABLE "passes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"title" text NOT NULL,
	"sessions_total" integer,
	"valid_until" date,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"contact_id" uuid NOT NULL,
	"order_id" uuid,
	"deal_id" uuid,
	"booking_id" text,
	"pass_id" uuid,
	"amount" numeric(12, 2) NOT NULL,
	"method" text DEFAULT 'cash' NOT NULL,
	"kind" text DEFAULT 'payment' NOT NULL,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"client_key" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"voided_by" uuid
);
--> statement-breakpoint
CREATE TABLE "price_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" DEFAULT 'homestory' NOT NULL,
	"group" text DEFAULT '' NOT NULL,
	"name" text NOT NULL,
	"unit" text DEFAULT 'шт' NOT NULL,
	"price" numeric(12, 2) DEFAULT '0' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid,
	"deal_id" uuid,
	"number" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"discount_percent" numeric(5, 2) DEFAULT '0' NOT NULL,
	"discount_label" text DEFAULT '' NOT NULL,
	"prepay_percent" numeric(5, 2) DEFAULT '50' NOT NULL,
	"terms" text DEFAULT '' NOT NULL,
	"language" "lang" DEFAULT 'ru' NOT NULL,
	"valid_until" date,
	"status" text DEFAULT 'draft' NOT NULL,
	"token" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"accepted_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"business" text,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "guests" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "resource_key" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "service_key" text;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "pass_id" uuid;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "origin" text DEFAULT 'altegio' NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "completed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "fabric_status" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "draft" text;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "channel" "channel";--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "ref_key" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX "passes_contact_idx" ON "passes" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payments_client_key_idx" ON "payments" USING btree ("client_key");--> statement-breakpoint
CREATE INDEX "payments_order_idx" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "payments_paid_idx" ON "payments" USING btree ("paid_at");--> statement-breakpoint
CREATE INDEX "payments_contact_idx" ON "payments" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_token_idx" ON "quotes" USING btree ("token");--> statement-breakpoint
CREATE UNIQUE INDEX "quotes_number_idx" ON "quotes" USING btree ("number");--> statement-breakpoint
CREATE INDEX "quotes_order_idx" ON "quotes" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "settings_key_idx" ON "settings" USING btree ("key",coalesce("business", ''));--> statement-breakpoint
CREATE INDEX "bookings_res_idx" ON "bookings" USING btree ("starts_at","resource_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tasks_ref_key_idx" ON "tasks" USING btree ("ref_key") WHERE "tasks"."ref_key" is not null;
--> statement-breakpoint
-- Data migration: orders.paid / orders.prepaid become derived values; the money that is already recorded
-- is moved into the payments journal as an "opening balance" so that totals do not drop to zero.
-- Idempotent: client_key is unique, so a repeated run inserts nothing.
INSERT INTO "payments" ("business", "contact_id", "order_id", "amount", "method", "kind", "paid_at", "note", "client_key")
SELECT 'homestory', o."contact_id", o."id", LEAST(o."prepaid", o."paid"), 'other', 'prepay', o."created_at", 'до внедрения журнала', 'legacy-prepaid:' || o."id"
FROM "orders" o WHERE o."prepaid" > 0 AND o."paid" > 0
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "payments" ("business", "contact_id", "order_id", "amount", "method", "kind", "paid_at", "note", "client_key")
SELECT 'homestory', o."contact_id", o."id", o."paid" - CASE WHEN o."prepaid" > 0 THEN LEAST(o."prepaid", o."paid") ELSE 0 END, 'other', 'other', o."created_at", 'до внедрения журнала', 'legacy-paid:' || o."id"
FROM "orders" o WHERE o."paid" - CASE WHEN o."prepaid" > 0 THEN LEAST(o."prepaid", o."paid") ELSE 0 END > 0
ON CONFLICT DO NOTHING;
