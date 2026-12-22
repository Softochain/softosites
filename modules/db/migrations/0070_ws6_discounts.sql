ALTER TABLE "discounts" ALTER COLUMN "code" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "method" text DEFAULT 'code' NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "title" text;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "applies_to" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "product_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "collection_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "min_quantity" integer;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "buy_x_get_y" jsonb;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "country_codes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "usage_limit_per_customer" integer;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "combines_with_product" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "combines_with_order" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD COLUMN "combines_with_shipping" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "discounts" ADD CONSTRAINT "discounts_code_for_code_method" CHECK ("discounts"."method" <> 'code' or "discounts"."code" is not null);