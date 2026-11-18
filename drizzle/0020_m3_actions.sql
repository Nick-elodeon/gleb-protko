-- M3 «Действия через Решения» (ads_actions, ads_intended_state, weekly reports, creative tags/links, material matches). Forward-only,
-- purely additive (CREATE TABLE / ADD COLUMN / CREATE INDEX). Default state: nothing changes behaviour — flags `ads.actions*` are off and
-- every cabinet gets `mutations_mode = 'off'`.
-- ROLLBACK PLAN (manual; pg_dump first): deploy the previous image, then
--   DROP TRIGGER ads_actions_guard ON ads_actions; DROP FUNCTION ads_actions_guard();
--   DROP TABLE ad_creative_links, ad_material_matches, ads_actions, ads_intended_state, creative_concepts, creative_tags, marketing_weekly_reports;
--   ALTER TABLE ad_accounts DROP COLUMN is_test, DROP COLUMN mutations_mode, DROP COLUMN mutations_armed_by, DROP COLUMN mutations_armed_at;
--   ALTER TABLE marketing_cards DROP COLUMN explain_text, DROP COLUMN explain_mode, DROP COLUMN ai_run_id, DROP COLUMN approval_id, DROP COLUMN action_id, DROP COLUMN verify;
--   DELETE FROM drizzle.__drizzle_migrations WHERE created_at = <folderMillis of this migration>. Export ads_actions first: it is the journal of money actions.
CREATE TABLE "ad_creative_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"platform" text NOT NULL,
	"ad_external_id" text NOT NULL,
	"concept_id" uuid,
	"post_id" uuid,
	"material_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"link_source" text NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_material_matches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"platform" text NOT NULL,
	"ad_external_id" text NOT NULL,
	"material_id" uuid NOT NULL,
	"method" text NOT NULL,
	"distance" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"business" "business",
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"kind" text NOT NULL,
	"target_level" text NOT NULL,
	"target_external_id" text NOT NULL,
	"object_id" uuid,
	"campaign_external_id" text,
	"before" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"after" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"fingerprint_before" text,
	"fingerprint_after" text,
	"request_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"approval_id" uuid,
	"card_id" uuid,
	"intent_id" uuid,
	"initiator" text DEFAULT 'user' NOT NULL,
	"requested_by" uuid,
	"decided_by" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"error_redacted" text,
	"revert_of" uuid,
	"revert_at" timestamp with time zone,
	"platform_request_id" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"is_test" boolean DEFAULT false NOT NULL,
	"model" text,
	"prompt_version" text,
	"sent_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"reconciled_at" timestamp with time zone,
	"verify_3d" jsonb,
	"verify_7d" jsonb,
	"prev_hash" text DEFAULT '' NOT NULL,
	"hash" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads_intended_state" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"platform" text NOT NULL,
	"account_id" text NOT NULL,
	"target_level" text NOT NULL,
	"target_external_id" text NOT NULL,
	"campaign_external_id" text,
	"desired" jsonb NOT NULL,
	"source" text NOT NULL,
	"priority" integer NOT NULL,
	"action_id" uuid,
	"fingerprint_after" text,
	"revert_to" jsonb,
	"revert_at" timestamp with time zone,
	"state" text DEFAULT 'active' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "creative_concepts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"angle" text NOT NULL,
	"hook_type" text,
	"character" text,
	"parent_id" uuid,
	"variant_changed" text,
	"name" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creative_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"concept_id" uuid,
	"ad_creative_link_id" uuid,
	"business" "business" NOT NULL,
	"angle" text,
	"format" text,
	"length_bucket" text,
	"hook_type" text,
	"hook_text" text,
	"hook_frame" text,
	"character" text,
	"lang_text" text,
	"lang_audio" text,
	"lang_caption" text,
	"audio" text,
	"offer" text,
	"cta" text,
	"setting" text,
	"season" text,
	"version" text,
	"risk" text,
	"ai_marked" boolean DEFAULT false NOT NULL,
	"set_by" text DEFAULT 'name' NOT NULL,
	"confidence" real,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_weekly_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"week_start" date NOT NULL,
	"facts" jsonb NOT NULL,
	"text" text NOT NULL,
	"mode" text NOT NULL,
	"ai_run_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "is_test" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "mutations_mode" text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "mutations_armed_by" uuid;--> statement-breakpoint
ALTER TABLE "ad_accounts" ADD COLUMN "mutations_armed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "marketing_cards" ADD COLUMN "explain_text" text;--> statement-breakpoint
ALTER TABLE "marketing_cards" ADD COLUMN "explain_mode" text;--> statement-breakpoint
ALTER TABLE "marketing_cards" ADD COLUMN "ai_run_id" uuid;--> statement-breakpoint
ALTER TABLE "marketing_cards" ADD COLUMN "approval_id" uuid;--> statement-breakpoint
ALTER TABLE "marketing_cards" ADD COLUMN "action_id" uuid;--> statement-breakpoint
ALTER TABLE "marketing_cards" ADD COLUMN "verify" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_creative_links_key_idx" ON "ad_creative_links" USING btree ("platform","ad_external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ad_material_matches_key_idx" ON "ad_material_matches" USING btree ("platform","ad_external_id","material_id");--> statement-breakpoint
CREATE INDEX "ad_material_matches_biz_idx" ON "ad_material_matches" USING btree ("business","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_actions_request_key_idx" ON "ads_actions" USING btree ("request_key");--> statement-breakpoint
CREATE UNIQUE INDEX "ads_actions_seq_idx" ON "ads_actions" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "ads_actions_biz_idx" ON "ads_actions" USING btree ("business","created_at");--> statement-breakpoint
CREATE INDEX "ads_actions_status_idx" ON "ads_actions" USING btree ("status","revert_at");--> statement-breakpoint
CREATE INDEX "ads_actions_target_idx" ON "ads_actions" USING btree ("platform","target_external_id","created_at");--> statement-breakpoint
CREATE INDEX "ads_actions_approval_idx" ON "ads_actions" USING btree ("approval_id");--> statement-breakpoint
CREATE INDEX "ads_intended_target_idx" ON "ads_intended_state" USING btree ("platform","target_external_id","state");--> statement-breakpoint
CREATE INDEX "ads_intended_revert_idx" ON "ads_intended_state" USING btree ("state","revert_at");--> statement-breakpoint
CREATE INDEX "creative_concepts_biz_idx" ON "creative_concepts" USING btree ("business","angle");--> statement-breakpoint
CREATE UNIQUE INDEX "creative_tags_link_idx" ON "creative_tags" USING btree ("ad_creative_link_id");--> statement-breakpoint
CREATE INDEX "creative_tags_biz_idx" ON "creative_tags" USING btree ("business","angle");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_weekly_reports_key_idx" ON "marketing_weekly_reports" USING btree ("business","week_start");--> statement-breakpoint
-- M3 review (M3-10, `11` §8.3 «append-only»): the journal of money actions cannot be deleted, its chained columns cannot be edited and a
-- status moves only forward. Execution fields (status, sent/executed/reconciled_at, fingerprint_after, platform_request_id, attempts,
-- error_redacted, verify_*) stay writable for the executor. Rollback: DROP TRIGGER ads_actions_guard ON ads_actions; DROP FUNCTION ads_actions_guard();
CREATE OR REPLACE FUNCTION ads_actions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ads_actions: журнал денежных действий только дополняется (удаление запрещено)';
  END IF;
  IF (NEW.id, NEW.seq, NEW.business, NEW.platform, NEW.account_id, NEW.kind, NEW.target_level, NEW.target_external_id, NEW.object_id,
      NEW.campaign_external_id, NEW.before, NEW.after, NEW.fingerprint_before, NEW.request_key, NEW.request_hash, NEW.approval_id, NEW.card_id,
      NEW.intent_id, NEW.initiator, NEW.requested_by, NEW.revert_of, NEW.revert_at, NEW.is_test, NEW.model, NEW.prompt_version, NEW.prev_hash,
      NEW.hash, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.seq, OLD.business, OLD.platform, OLD.account_id, OLD.kind, OLD.target_level, OLD.target_external_id, OLD.object_id,
      OLD.campaign_external_id, OLD.before, OLD.after, OLD.fingerprint_before, OLD.request_key, OLD.request_hash, OLD.approval_id, OLD.card_id,
      OLD.intent_id, OLD.initiator, OLD.requested_by, OLD.revert_of, OLD.revert_at, OLD.is_test, OLD.model, OLD.prompt_version, OLD.prev_hash,
      OLD.hash, OLD.created_at) THEN
    RAISE EXCEPTION 'ads_actions: неизменяемые поля журнала менять нельзя';
  END IF;
  IF OLD.decided_by IS NOT NULL AND NEW.decided_by IS DISTINCT FROM OLD.decided_by THEN
    RAISE EXCEPTION 'ads_actions: утвердившего менять нельзя';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT (
       (OLD.status = 'queued' AND NEW.status IN ('sent', 'ok', 'cancelled'))
    OR (OLD.status = 'sent' AND NEW.status IN ('ok', 'failed', 'unknown'))
    OR (OLD.status = 'unknown' AND NEW.status IN ('ok', 'failed'))
    OR (OLD.status = 'ok' AND NEW.status = 'reverted')) THEN
    RAISE EXCEPTION 'ads_actions: статус % → % не допускается', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER ads_actions_guard BEFORE UPDATE OR DELETE ON ads_actions FOR EACH ROW EXECUTE FUNCTION ads_actions_guard();
