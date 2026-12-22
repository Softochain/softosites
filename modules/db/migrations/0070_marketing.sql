CREATE TABLE "marketing_browser_context" (
	"shop_id" text NOT NULL,
	"cart_hash" text NOT NULL,
	"fbp" text,
	"fbc" text,
	"ttclid" text,
	"ttp" text,
	"ga_client_id" text,
	"ip" text,
	"user_agent" text,
	"page_url" text,
	"analytics" boolean DEFAULT false NOT NULL,
	"marketing" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "marketing_browser_context_shop_id_cart_hash_pk" PRIMARY KEY("shop_id","cart_hash")
);
--> statement-breakpoint
CREATE TABLE "marketing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"platform" text NOT NULL,
	"event_name" text NOT NULL,
	"event_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"response_status" integer,
	"last_error" text,
	"test" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_redirects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"from_path" text NOT NULL,
	"to_url" text NOT NULL,
	"status" integer DEFAULT 301 NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_seo" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"target" text NOT NULL,
	"key" text NOT NULL,
	"title" text,
	"description" text,
	"canonical" text,
	"noindex" boolean DEFAULT false NOT NULL,
	"nofollow" boolean DEFAULT false NOT NULL,
	"social_title" text,
	"social_description" text,
	"social_image" text,
	"json_ld" text,
	"hreflang" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"focus_keyword" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_settings" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"meta_access_token" text,
	"ga4_api_secret" text,
	"tiktok_access_token" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "marketing_snippets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"name" text NOT NULL,
	"location" text NOT NULL,
	"code" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"pages" text[] DEFAULT '{}' NOT NULL,
	"consent" text DEFAULT 'none' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "marketing_browser_context" ADD CONSTRAINT "marketing_browser_context_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_events" ADD CONSTRAINT "marketing_events_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_redirects" ADD CONSTRAINT "marketing_redirects_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_seo" ADD CONSTRAINT "marketing_seo_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_settings" ADD CONSTRAINT "marketing_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "marketing_snippets" ADD CONSTRAINT "marketing_snippets_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "marketing_browser_context_updated_idx" ON "marketing_browser_context" USING btree ("updated_at");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_events_dedup_idx" ON "marketing_events" USING btree ("shop_id","platform","event_name","event_id");--> statement-breakpoint
CREATE INDEX "marketing_events_due_idx" ON "marketing_events" USING btree ("status","next_attempt_at");--> statement-breakpoint
CREATE INDEX "marketing_events_shop_idx" ON "marketing_events" USING btree ("shop_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_redirects_from_idx" ON "marketing_redirects" USING btree ("shop_id","from_path");--> statement-breakpoint
CREATE UNIQUE INDEX "marketing_seo_target_idx" ON "marketing_seo" USING btree ("shop_id","target","key");--> statement-breakpoint
CREATE INDEX "marketing_snippets_shop_idx" ON "marketing_snippets" USING btree ("shop_id","location","position");