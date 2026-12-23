CREATE TABLE "shipping_zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"name" text NOT NULL,
	"district_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"thana_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fallback" boolean DEFAULT false NOT NULL,
	"price_cents" integer NOT NULL,
	"weight_tiers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"extra_per_kg_cents" integer DEFAULT 0 NOT NULL,
	"free_above_cents" integer,
	"min_days" integer,
	"max_days" integer,
	"estimate_text" text,
	"active" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "checkout_fingerprint" text;--> statement-breakpoint
ALTER TABLE "carts" ADD COLUMN "completed_at" timestamp;--> statement-breakpoint
ALTER TABLE "product_variants" ADD COLUMN "weight_grams" integer;--> statement-breakpoint
ALTER TABLE "shipping_zones" ADD CONSTRAINT "shipping_zones_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shipping_zones_shop_idx" ON "shipping_zones" USING btree ("shop_id","position");--> statement-breakpoint
CREATE INDEX "carts_shop_fingerprint_idx" ON "carts" USING btree ("shop_id","checkout_fingerprint","completed_at") WHERE "carts"."checkout_fingerprint" is not null;