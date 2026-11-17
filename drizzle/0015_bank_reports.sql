CREATE TABLE "bank_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"statement_id" uuid NOT NULL,
	"account_iban" text DEFAULT '' NOT NULL,
	"booked_on" date NOT NULL,
	"value_on" date,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"counterparty" text DEFAULT '' NOT NULL,
	"counterparty_iban" text DEFAULT '' NOT NULL,
	"purpose" text DEFAULT '' NOT NULL,
	"reference" text DEFAULT '' NOT NULL,
	"bank_ref" text DEFAULT '' NOT NULL,
	"dedupe_key" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"payment_id" uuid,
	"invoice_id" uuid,
	"order_id" uuid,
	"expense_id" uuid,
	"ignored_reason" text,
	"matched_by" uuid,
	"matched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"mapping" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bank_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"business" "business",
	"format" text NOT NULL,
	"file_name" text DEFAULT '' NOT NULL,
	"file_sha256" text NOT NULL,
	"account_iban" text DEFAULT '' NOT NULL,
	"currency" text DEFAULT 'EUR' NOT NULL,
	"period_from" date,
	"period_to" date,
	"line_count" integer DEFAULT 0 NOT NULL,
	"new_count" integer DEFAULT 0 NOT NULL,
	"duplicate_count" integer DEFAULT 0 NOT NULL,
	"opening_cents" integer,
	"closing_cents" integer,
	"profile" text,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "month_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid,
	"approval_id" uuid,
	"snapshot" jsonb,
	"reopened_at" timestamp with time zone,
	"reopened_by" uuid,
	"reopen_reason" text,
	"reopen_count" integer DEFAULT 0 NOT NULL,
	"history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "bank_lines_dedupe_idx" ON "bank_lines" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "bank_lines_statement_idx" ON "bank_lines" USING btree ("statement_id","booked_on");--> statement-breakpoint
CREATE INDEX "bank_lines_status_idx" ON "bank_lines" USING btree ("status");--> statement-breakpoint
CREATE INDEX "bank_lines_invoice_idx" ON "bank_lines" USING btree ("invoice_id");--> statement-breakpoint
CREATE INDEX "bank_lines_expense_idx" ON "bank_lines" USING btree ("expense_id");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_lines_payment_uniq" ON "bank_lines" USING btree ("payment_id") WHERE "bank_lines"."payment_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_lines_expense_uniq" ON "bank_lines" USING btree ("expense_id") WHERE "bank_lines"."expense_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "bank_profiles_name_idx" ON "bank_profiles" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "bank_statements_sha_idx" ON "bank_statements" USING btree ("file_sha256");--> statement-breakpoint
CREATE INDEX "bank_statements_period_idx" ON "bank_statements" USING btree ("period_from","period_to");--> statement-breakpoint
CREATE UNIQUE INDEX "month_closes_period_idx" ON "month_closes" USING btree ("period");