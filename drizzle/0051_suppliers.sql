CREATE TABLE "supplier_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier" text NOT NULL,
	"fields" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secret_cipher" text,
	"secret_kid" text,
	"token_cipher" text,
	"token_kid" text,
	"token_exp" timestamp with time zone,
	"status" text DEFAULT 'off' NOT NULL,
	"last_ok_at" timestamp with time zone,
	"last_check_at" timestamp with time zone,
	"last_error" text,
	"error_notified_at" timestamp with time zone,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_price_cache" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier" text NOT NULL,
	"product_key" text NOT NULL,
	"config_hash" text NOT NULL,
	"w_mm" integer NOT NULL,
	"h_mm" integer NOT NULL,
	"purchase_cents" integer,
	"list_cents" integer,
	"allowed" boolean DEFAULT true NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_price_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"watch_id" uuid NOT NULL,
	"supplier" text NOT NULL,
	"product_key" text NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"old_cents" integer,
	"new_cents" integer,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "supplier_price_watch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier" text NOT NULL,
	"product_key" text NOT NULL,
	"group_key" text DEFAULT '' NOT NULL,
	"label" text DEFAULT '' NOT NULL,
	"choices" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"w_mm" integer NOT NULL,
	"h_mm" integer NOT NULL,
	"last_cents" integer,
	"last_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "supplier_products" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier" text NOT NULL,
	"key" text NOT NULL,
	"kind" text DEFAULT '' NOT NULL,
	"path" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"snapshot" jsonb,
	"snapshot_at" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"removed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "supplier_price_changes" ADD CONSTRAINT "supplier_price_changes_watch_id_supplier_price_watch_id_fk" FOREIGN KEY ("watch_id") REFERENCES "public"."supplier_price_watch"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_accounts_supplier_idx" ON "supplier_accounts" USING btree ("supplier");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_price_cache_key_idx" ON "supplier_price_cache" USING btree ("supplier","product_key","config_hash","w_mm","h_mm");--> statement-breakpoint
CREATE INDEX "supplier_price_changes_at_idx" ON "supplier_price_changes" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_price_watch_key_idx" ON "supplier_price_watch" USING btree ("supplier","product_key","group_key");--> statement-breakpoint
CREATE UNIQUE INDEX "supplier_products_key_idx" ON "supplier_products" USING btree ("supplier","key");--> statement-breakpoint
CREATE INDEX "supplier_products_kind_idx" ON "supplier_products" USING btree ("supplier","kind");