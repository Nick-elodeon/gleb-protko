CREATE TABLE "estimate_catalog" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"unit" text DEFAULT 'm' NOT NULL,
	"price_cents" integer,
	"cost_cents" integer,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"origin" text DEFAULT 'seed' NOT NULL,
	"sort" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "estimate_rules" (
	"key" text PRIMARY KEY NOT NULL,
	"rules" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "estimates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"client_name" text DEFAULT '' NOT NULL,
	"doc" jsonb NOT NULL,
	"total_cents" integer DEFAULT 0 NOT NULL,
	"contact_id" uuid,
	"order_id" uuid,
	"deal_id" uuid,
	"quote_id" uuid,
	"source" text DEFAULT 'manual' NOT NULL,
	"source_text" text DEFAULT '' NOT NULL,
	"rev" integer DEFAULT 1 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "estimate_catalog_code_idx" ON "estimate_catalog" USING btree ("code");--> statement-breakpoint
CREATE INDEX "estimate_catalog_kind_idx" ON "estimate_catalog" USING btree ("kind");--> statement-breakpoint
CREATE UNIQUE INDEX "estimates_number_idx" ON "estimates" USING btree ("number");--> statement-breakpoint
CREATE INDEX "estimates_updated_idx" ON "estimates" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "estimates_order_idx" ON "estimates" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "estimates_contact_idx" ON "estimates" USING btree ("contact_id");