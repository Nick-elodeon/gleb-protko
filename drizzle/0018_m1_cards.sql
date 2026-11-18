-- 0018 M1 (overview, rule cards, money v1, linter, marketing notifications). Forward-only, purely additive.
-- ROLLBACK PLAN (manual; pg_dump first): deploy the previous image, then
--   DROP TABLE lead_how_found, marketing_card_suppressions, marketing_cards, marketing_lint_acks, marketing_manual_spend,
--     marketing_money_settings, marketing_notify_prefs, marketing_rule_params, marketing_tracking_confirmations;
--   ALTER TABLE posts DROP COLUMN music; ALTER TABLE expenses DROP COLUMN platform_invoice;
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = <folderMillis of 0018>. Roll 0018 back before 0017.
CREATE TABLE "lead_how_found" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"source" text NOT NULL,
	"set_by" uuid,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_card_suppressions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"rule_key" text NOT NULL,
	"object_external_id" text DEFAULT '' NOT NULL,
	"until" timestamp with time zone,
	"reason" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_cards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"rule_key" text NOT NULL,
	"source" text DEFAULT 'rule' NOT NULL,
	"object_platform" text DEFAULT 'meta' NOT NULL,
	"object_external_id" text DEFAULT '' NOT NULL,
	"object_name" text DEFAULT '' NOT NULL,
	"title" text NOT NULL,
	"observation" text DEFAULT '' NOT NULL,
	"evidence" jsonb NOT NULL,
	"proposal" jsonb NOT NULL,
	"money_effect_low_cents" integer,
	"money_effect_high_cents" integer,
	"confidence" text DEFAULT 'medium' NOT NULL,
	"urgency" text DEFAULT 'normal' NOT NULL,
	"priority_score" real DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"dismiss_reason" text,
	"snoozed_until" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"dedupe_key" text NOT NULL,
	"shown_on" date NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_lint_acks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"rule_code" text NOT NULL,
	"term" text NOT NULL,
	"reason" text NOT NULL,
	"evidence_url" text NOT NULL,
	"acked_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_manual_spend" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"platform" text DEFAULT 'google' NOT NULL,
	"period_from" date NOT NULL,
	"period_to" date NOT NULL,
	"spend_cents" integer NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"entered_by" uuid,
	"entered_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_money_settings" (
	"business" "business" PRIMARY KEY NOT NULL,
	"vat_nonrecoverable_pct" real,
	"vat_answered_by" uuid,
	"vat_answered_at" timestamp with time zone,
	"legal_entity" text,
	"same_legal_entity" boolean,
	"vat_included" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_notify_prefs" (
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_notify_prefs_user_id_type_pk" PRIMARY KEY("user_id","type")
);
--> statement-breakpoint
CREATE TABLE "marketing_rule_params" (
	"business" "business" NOT NULL,
	"rule_key" text NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_rule_params_business_rule_key_pk" PRIMARY KEY("business","rule_key")
);
--> statement-breakpoint
CREATE TABLE "marketing_tracking_confirmations" (
	"business" "business" NOT NULL,
	"platform" text DEFAULT 'meta' NOT NULL,
	"campaign_id" text NOT NULL,
	"confirmed" boolean DEFAULT true NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"set_by" uuid,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_tracking_confirmations_business_platform_campaign_id_pk" PRIMARY KEY("business","platform","campaign_id")
);
--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "music" text;--> statement-breakpoint
ALTER TABLE "expenses" ADD COLUMN "platform_invoice" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "lead_how_found_entity_idx" ON "lead_how_found" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "lead_how_found_biz_idx" ON "lead_how_found" USING btree ("business","set_at");--> statement-breakpoint
CREATE INDEX "marketing_card_supp_idx" ON "marketing_card_suppressions" USING btree ("business","rule_key","object_external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_cards_dedupe_live_idx" ON "marketing_cards" USING btree ("dedupe_key") WHERE "marketing_cards"."status" in ('queued','active','snoozed','prepared');--> statement-breakpoint
CREATE INDEX "marketing_cards_biz_status_idx" ON "marketing_cards" USING btree ("business","status","shown_on");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_lint_acks_key_idx" ON "marketing_lint_acks" USING btree ("entity_type","entity_id","rule_code","term");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_manual_spend_key_idx" ON "marketing_manual_spend" USING btree ("business","platform","period_from","period_to");--> statement-breakpoint
CREATE INDEX "marketing_manual_spend_idx" ON "marketing_manual_spend" USING btree ("business","period_from");