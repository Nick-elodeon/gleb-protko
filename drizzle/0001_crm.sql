CREATE TYPE "public"."business" AS ENUM('polar', 'homestory');--> statement-breakpoint
CREATE TYPE "public"."campaign_status" AS ENUM('draft', 'scheduled', 'sending', 'sent', 'failed');--> statement-breakpoint
CREATE TYPE "public"."channel" AS ENUM('instagram', 'whatsapp', 'telegram', 'email', 'sms', 'phone', 'web', 'altegio', 'meta_lead');--> statement-breakpoint
CREATE TYPE "public"."conv_status" AS ENUM('open', 'pending', 'closed');--> statement-breakpoint
CREATE TYPE "public"."deal_status" AS ENUM('open', 'won', 'lost');--> statement-breakpoint
CREATE TYPE "public"."msg_dir" AS ENUM('in', 'out', 'note');--> statement-breakpoint
CREATE TYPE "public"."order_kind" AS ENUM('cleaning', 'sewing');--> statement-breakpoint
CREATE TYPE "public"."order_stage" AS ENUM('new', 'measure', 'quote', 'prepaid', 'pickup', 'in_work', 'ready', 'delivery', 'done', 'cancelled');--> statement-breakpoint
CREATE TABLE "activities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"business" "business",
	"kind" text NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"ref" text,
	"actor" text DEFAULT 'system' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "automations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"trigger" text NOT NULL,
	"param" text DEFAULT '' NOT NULL,
	"channel" "channel" NOT NULL,
	"text" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"sent_30d" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"name" text NOT NULL,
	"channel" "channel" NOT NULL,
	"segment" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"status" "campaign_status" DEFAULT 'draft' NOT NULL,
	"scheduled_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"stats" jsonb DEFAULT '{"recipients":0,"delivered":0,"replied":0,"booked":0}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"phone" text,
	"email" text,
	"ig_username" text,
	"ig_user_id" text,
	"telegram_id" text,
	"telegram_username" text,
	"language" "lang" DEFAULT 'lv' NOT NULL,
	"businesses" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" "channel",
	"address" text,
	"note" text DEFAULT '' NOT NULL,
	"consent" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"altegio_client_id" text,
	"visits" integer DEFAULT 0 NOT NULL,
	"last_visit_at" timestamp with time zone,
	"ltv" numeric(12, 2) DEFAULT '0' NOT NULL,
	"last_activity_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"channel" "channel" NOT NULL,
	"external_id" text NOT NULL,
	"contact_id" uuid NOT NULL,
	"status" "conv_status" DEFAULT 'open' NOT NULL,
	"assignee_id" uuid,
	"unread" integer DEFAULT 0 NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_preview" text DEFAULT '' NOT NULL,
	"window_ends_at" timestamp with time zone,
	"sla_due_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "deals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"contact_id" uuid NOT NULL,
	"title" text NOT NULL,
	"stage" text NOT NULL,
	"status" "deal_status" DEFAULT 'open' NOT NULL,
	"value" numeric(12, 2) DEFAULT '0' NOT NULL,
	"source" "channel",
	"campaign" text,
	"owner_id" uuid,
	"lost_reason" text,
	"expected_at" timestamp with time zone,
	"stage_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"direction" "msg_dir" NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"external_id" text,
	"author_id" uuid,
	"delivery" text DEFAULT 'sent' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer NOT NULL,
	"kind" "order_kind" NOT NULL,
	"stage" "order_stage" DEFAULT 'new' NOT NULL,
	"contact_id" uuid NOT NULL,
	"deal_id" uuid,
	"address" text DEFAULT '' NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"total" numeric(12, 2) DEFAULT '0' NOT NULL,
	"prepaid" numeric(12, 2) DEFAULT '0' NOT NULL,
	"paid" numeric(12, 2) DEFAULT '0' NOT NULL,
	"measure_at" timestamp with time zone,
	"pickup_at" timestamp with time zone,
	"due_at" timestamp with time zone,
	"delivery_at" timestamp with time zone,
	"assignee_id" uuid,
	"note" text DEFAULT '' NOT NULL,
	"stage_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reply_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"title" text NOT NULL,
	"text" text NOT NULL,
	"shortcut" text,
	"language" "lang" DEFAULT 'ru' NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"title" text NOT NULL,
	"due_at" timestamp with time zone,
	"done" boolean DEFAULT false NOT NULL,
	"contact_id" uuid,
	"deal_id" uuid,
	"order_id" uuid,
	"assignee_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_insights_daily" ADD COLUMN "business" "business" DEFAULT 'polar' NOT NULL;--> statement-breakpoint
ALTER TABLE "bookings" ADD COLUMN "contact_id" uuid;--> statement-breakpoint
ALTER TABLE "hypotheses" ADD COLUMN "business" "business";--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "business" "business" DEFAULT 'polar' NOT NULL;--> statement-breakpoint
CREATE INDEX "act_contact_idx" ON "activities" USING btree ("contact_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "automations_key_idx" ON "automations" USING btree ("business","key");--> statement-breakpoint
CREATE INDEX "contacts_phone_idx" ON "contacts" USING btree ("phone");--> statement-breakpoint
CREATE INDEX "contacts_email_idx" ON "contacts" USING btree ("email");--> statement-breakpoint
CREATE INDEX "contacts_ig_idx" ON "contacts" USING btree ("ig_user_id");--> statement-breakpoint
CREATE INDEX "contacts_activity_idx" ON "contacts" USING btree ("last_activity_at");--> statement-breakpoint
CREATE UNIQUE INDEX "conv_ext_idx" ON "conversations" USING btree ("channel","external_id","business");--> statement-breakpoint
CREATE INDEX "conv_last_idx" ON "conversations" USING btree ("last_message_at");--> statement-breakpoint
CREATE INDEX "deals_biz_idx" ON "deals" USING btree ("business","status");--> statement-breakpoint
CREATE INDEX "msg_conv_idx" ON "messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "msg_ext_idx" ON "messages" USING btree ("external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "orders_number_idx" ON "orders" USING btree ("number");--> statement-breakpoint
CREATE INDEX "orders_stage_idx" ON "orders" USING btree ("stage");--> statement-breakpoint
CREATE INDEX "tasks_due_idx" ON "tasks" USING btree ("done","due_at");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_dedupe_idx" ON "webhook_events" USING btree ("provider","dedupe_key");