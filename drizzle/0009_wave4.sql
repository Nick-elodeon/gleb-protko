CREATE TABLE "feedback" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"contact_id" uuid,
	"source" text DEFAULT 'manual' NOT NULL,
	"ref_type" text,
	"ref_id" text,
	"link_id" uuid,
	"rating" smallint NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'new' NOT NULL,
	"public_ok" boolean DEFAULT false NOT NULL,
	"handled_by" uuid,
	"handled_at" timestamp with time zone,
	"submits" integer DEFAULT 1 NOT NULL,
	"task_id" uuid,
	"lab_item_id" uuid,
	"post_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "feedback_link_id_unique" UNIQUE("link_id"),
	CONSTRAINT "feedback_rating_chk" CHECK ("feedback"."rating" between 1 and 5)
);
--> statement-breakpoint
CREATE TABLE "consent_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"status" text NOT NULL,
	"channel" text,
	"source" text NOT NULL,
	"text_version" text,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"actor_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "waivers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contact_id" uuid NOT NULL,
	"booking_id" text,
	"version" text NOT NULL,
	"lang" text DEFAULT 'ru' NOT NULL,
	"flagged_items" text,
	"kid" text,
	"result" text NOT NULL,
	"signed_name" text,
	"signed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip_hash" text,
	"consent_id" uuid,
	"valid_until" date NOT NULL,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"decision" text,
	"review_note_enc" text,
	"purged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "feedback_biz_created_idx" ON "feedback" USING btree ("business","created_at");--> statement-breakpoint
CREATE INDEX "feedback_status_idx" ON "feedback" USING btree ("status");--> statement-breakpoint
CREATE INDEX "feedback_contact_idx" ON "feedback" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "feedback_ref_idx" ON "feedback" USING btree ("ref_type","ref_id");--> statement-breakpoint
CREATE INDEX "consent_records_contact_idx" ON "consent_records" USING btree ("contact_id","purpose","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "waivers_contact_idx" ON "waivers" USING btree ("contact_id","signed_at" DESC NULLS LAST);