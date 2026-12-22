CREATE TABLE "landing_orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"landing_page_id" uuid,
	"order_id" uuid NOT NULL,
	"order_number" integer NOT NULL,
	"event_id" text,
	"attribution" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"total_cents" integer NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "landing_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"template" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"products" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"document" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"seo_title" text,
	"seo_description" text,
	"og_image" text,
	"noindex" boolean DEFAULT true NOT NULL,
	"published_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "landing_orders" ADD CONSTRAINT "landing_orders_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landing_orders" ADD CONSTRAINT "landing_orders_landing_page_id_landing_pages_id_fk" FOREIGN KEY ("landing_page_id") REFERENCES "public"."landing_pages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "landing_pages" ADD CONSTRAINT "landing_pages_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "landing_orders_order_idx" ON "landing_orders" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "landing_orders_page_idx" ON "landing_orders" USING btree ("landing_page_id","created_at");--> statement-breakpoint
CREATE INDEX "landing_orders_event_idx" ON "landing_orders" USING btree ("shop_id","event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "landing_pages_shop_slug_idx" ON "landing_pages" USING btree ("shop_id","slug");