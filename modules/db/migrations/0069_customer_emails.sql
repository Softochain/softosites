CREATE TABLE "customer_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"customer_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"token_hash" text NOT NULL,
	"password_hash" text,
	"expires_at" timestamp NOT NULL,
	"used_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "email_sender" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"from_name" text,
	"reply_to" text,
	"accent_color" text,
	"domain" text,
	"from_local_part" text DEFAULT 'orders' NOT NULL,
	"dkim_selector" text,
	"dkim_public_key" text,
	"dkim_private_key" text,
	"domain_verified_at" timestamp with time zone,
	"dns_check" jsonb,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "email_deliveries_cart_once_idx";--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "email_verified_at" timestamp;--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "addresses" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "abandoned_cart_settings" ADD COLUMN "steps_minutes" jsonb DEFAULT '[60,1440,4320]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "email_deliveries" ADD COLUMN "step" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "fulfillments" ADD COLUMN "delivered_at" timestamp;--> statement-breakpoint
ALTER TABLE "customer_tokens" ADD CONSTRAINT "customer_tokens_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "customer_tokens" ADD CONSTRAINT "customer_tokens_customer_id_customers_id_fk" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_sender" ADD CONSTRAINT "email_sender_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "customer_tokens_hash_idx" ON "customer_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "customer_tokens_customer_idx" ON "customer_tokens" USING btree ("customer_id","purpose");--> statement-breakpoint
CREATE UNIQUE INDEX "email_deliveries_cart_step_once_idx" ON "email_deliveries" USING btree ("cart_id","notification","step") WHERE "email_deliveries"."cart_id" is not null;--> statement-breakpoint
-- Shops that already send a reminder keep its timing as the first step; the 24 h and 72 h steps follow it
UPDATE "abandoned_cart_settings" SET "steps_minutes" = (SELECT jsonb_agg(DISTINCT m ORDER BY m) FROM unnest(ARRAY["delay_minutes", 1440, 4320]) AS m WHERE m >= "delay_minutes");
