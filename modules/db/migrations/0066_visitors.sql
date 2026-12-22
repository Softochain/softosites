CREATE TABLE "visitor_conversions" (
	"order_id" uuid PRIMARY KEY NOT NULL,
	"shop_id" text NOT NULL,
	"visitor_id" text NOT NULL,
	"session_id" text NOT NULL,
	"source" text NOT NULL,
	"campaign" text,
	"total_cents" bigint,
	"currency" text,
	"ordered_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "visitor_daily" (
	"shop_id" text NOT NULL,
	"day" date NOT NULL,
	"dim" text NOT NULL,
	"key" text NOT NULL,
	"pageviews" integer DEFAULT 0 NOT NULL,
	"visitors" integer DEFAULT 0 NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "visitor_daily_shop_id_day_dim_key_pk" PRIMARY KEY("shop_id","day","dim","key")
);
--> statement-breakpoint
CREATE TABLE "visitor_hits" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "visitor_hits_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"shop_id" text NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"kind" text DEFAULT 'pv' NOT NULL,
	"event" text,
	"value" bigint,
	"visitor_id" text NOT NULL,
	"session_id" text NOT NULL,
	"path" text NOT NULL,
	"title" text,
	"referrer" text,
	"ref_host" text,
	"source" text DEFAULT 'Direct' NOT NULL,
	"medium" text,
	"campaign" text,
	"term" text,
	"content" text,
	"click_id" text,
	"ip" text,
	"country" text,
	"region" text,
	"city" text,
	"lat" real,
	"lon" real,
	"device" text,
	"os" text,
	"browser" text,
	"screen_w" smallint,
	"screen_h" smallint,
	"lang" text,
	"cart_id" uuid
);
--> statement-breakpoint
CREATE TABLE "visitor_settings" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"mask_ip" boolean DEFAULT false NOT NULL,
	"retention_days" integer DEFAULT 30 NOT NULL,
	"timezone" text DEFAULT 'Asia/Dhaka' NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "visitor_conversions" ADD CONSTRAINT "visitor_conversions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visitor_daily" ADD CONSTRAINT "visitor_daily_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visitor_hits" ADD CONSTRAINT "visitor_hits_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "visitor_settings" ADD CONSTRAINT "visitor_settings_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "visitor_conversions_shop_idx" ON "visitor_conversions" USING btree ("shop_id","ordered_at");--> statement-breakpoint
CREATE INDEX "visitor_hits_shop_ts_idx" ON "visitor_hits" USING btree ("shop_id","ts");--> statement-breakpoint
CREATE INDEX "visitor_hits_shop_visitor_idx" ON "visitor_hits" USING btree ("shop_id","visitor_id","ts");--> statement-breakpoint
CREATE INDEX "visitor_hits_cart_idx" ON "visitor_hits" USING btree ("cart_id");