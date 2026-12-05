CREATE TABLE "idea_analysis" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"idea_id" uuid NOT NULL,
	"business" "business",
	"policy_version" integer NOT NULL,
	"card" jsonb NOT NULL,
	"trend" integer NOT NULL,
	"viral" integer NOT NULL,
	"sell" integer NOT NULL,
	"components" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idea_leaders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"outcome_id" uuid NOT NULL,
	"idea_id" uuid NOT NULL,
	"network" text NOT NULL,
	"format" text NOT NULL,
	"lift" real NOT NULL,
	"lift_shrunk" real NOT NULL,
	"group_size" integer NOT NULL,
	"reasons" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"incomplete" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'candidate' NOT NULL,
	"used_in_idea_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"week_start" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "idea_outcomes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business" NOT NULL,
	"idea_id" uuid,
	"post_id" uuid,
	"network" text NOT NULL,
	"format" text NOT NULL,
	"remote_id" text NOT NULL,
	"window_kind" text NOT NULL,
	"metrics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"engagement" real,
	"exposure" integer,
	"boosted" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "parent_idea_id" uuid;--> statement-breakpoint
ALTER TABLE "content_ideas" ADD COLUMN "lineage" text;--> statement-breakpoint
ALTER TABLE "idea_analysis" ADD CONSTRAINT "idea_analysis_idea_id_content_ideas_id_fk" FOREIGN KEY ("idea_id") REFERENCES "public"."content_ideas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "idea_leaders" ADD CONSTRAINT "idea_leaders_outcome_id_idea_outcomes_id_fk" FOREIGN KEY ("outcome_id") REFERENCES "public"."idea_outcomes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "idea_analysis_idea_idx" ON "idea_analysis" USING btree ("idea_id");--> statement-breakpoint
CREATE INDEX "idea_analysis_created_idx" ON "idea_analysis" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "idea_leaders_outcome_idx" ON "idea_leaders" USING btree ("outcome_id");--> statement-breakpoint
CREATE INDEX "idea_leaders_biz_idx" ON "idea_leaders" USING btree ("business","week_start");--> statement-breakpoint
CREATE UNIQUE INDEX "idea_outcomes_remote_window_idx" ON "idea_outcomes" USING btree ("remote_id","window_kind");--> statement-breakpoint
CREATE INDEX "idea_outcomes_biz_idx" ON "idea_outcomes" USING btree ("business","network","format","published_at");