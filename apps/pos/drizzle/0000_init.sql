CREATE TABLE "app_pos"."held_carts" (
	"id" text PRIMARY KEY NOT NULL,
	"instance" text NOT NULL,
	"shop_id" text NOT NULL,
	"register_id" text,
	"label" text NOT NULL,
	"cart" jsonb NOT NULL,
	"created_by" text NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_pos"."registers" (
	"id" text PRIMARY KEY NOT NULL,
	"instance" text NOT NULL,
	"shop_id" text NOT NULL,
	"name" text NOT NULL,
	"location" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"z_count" integer DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_pos"."sales" (
	"id" text PRIMARY KEY NOT NULL,
	"instance" text NOT NULL,
	"shop_id" text NOT NULL,
	"client_key" text NOT NULL,
	"kind" text NOT NULL,
	"session_id" text,
	"register_id" text,
	"order_id" text NOT NULL,
	"order_number" integer,
	"cashier" text NOT NULL,
	"total_cents" integer NOT NULL,
	"discount_cents" integer DEFAULT 0 NOT NULL,
	"tax_cents" integer DEFAULT 0 NOT NULL,
	"change_cents" integer DEFAULT 0 NOT NULL,
	"due_cents" integer DEFAULT 0 NOT NULL,
	"tenders" jsonb NOT NULL,
	"stock_conflict" boolean DEFAULT false NOT NULL,
	"offline" boolean DEFAULT false NOT NULL,
	"created_at" bigint NOT NULL,
	CONSTRAINT "sales_client_key" UNIQUE("instance","shop_id","client_key")
);
--> statement-breakpoint
CREATE TABLE "app_pos"."sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"instance" text NOT NULL,
	"shop_id" text NOT NULL,
	"register_id" text NOT NULL,
	"opened_by" text NOT NULL,
	"opened_at" bigint NOT NULL,
	"opening_float_cents" integer NOT NULL,
	"closed_by" text,
	"closed_at" bigint,
	"counted_cash_cents" integer,
	"z_report" jsonb,
	"z_number" integer,
	"note" text
);
--> statement-breakpoint
CREATE INDEX "held_carts_shop_idx" ON "app_pos"."held_carts" USING btree ("instance","shop_id","created_at");--> statement-breakpoint
CREATE INDEX "registers_shop_idx" ON "app_pos"."registers" USING btree ("instance","shop_id");--> statement-breakpoint
CREATE INDEX "sales_session_idx" ON "app_pos"."sales" USING btree ("session_id");--> statement-breakpoint
CREATE INDEX "sales_shop_time_idx" ON "app_pos"."sales" USING btree ("instance","shop_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sessions_one_open_idx" ON "app_pos"."sessions" USING btree ("instance","shop_id","register_id") WHERE "app_pos"."sessions"."closed_at" is null;--> statement-breakpoint
CREATE INDEX "sessions_register_idx" ON "app_pos"."sessions" USING btree ("instance","shop_id","register_id","opened_at");