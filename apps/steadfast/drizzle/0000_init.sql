CREATE TABLE "app_steadfast"."consignments" (
	"instance" text NOT NULL,
	"shop_id" text NOT NULL,
	"order_id" text NOT NULL,
	"order_number" integer NOT NULL,
	"reference" text NOT NULL,
	"consignment_id" text,
	"tracking_code" text,
	"tracking_url" text,
	"label_token" text NOT NULL,
	"cod_amount" integer DEFAULT 0 NOT NULL,
	"recipient_name" text DEFAULT '' NOT NULL,
	"recipient_phone" text DEFAULT '' NOT NULL,
	"recipient_address" text DEFAULT '' NOT NULL,
	"weight_kg" text DEFAULT '0.5' NOT NULL,
	"state" text NOT NULL,
	"status" text DEFAULT 'booked' NOT NULL,
	"raw_status" text,
	"error" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "consignments_instance_shop_id_order_id_pk" PRIMARY KEY("instance","shop_id","order_id")
);
--> statement-breakpoint
CREATE TABLE "app_steadfast"."events" (
	"id" serial PRIMARY KEY NOT NULL,
	"instance" text NOT NULL,
	"shop_id" text NOT NULL,
	"order_id" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"raw_status" text,
	"message" text,
	"source" text NOT NULL,
	"applied" boolean DEFAULT false NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_steadfast"."hooks" (
	"token" text PRIMARY KEY NOT NULL,
	"instance" text NOT NULL,
	"shop_id" text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "consignments_label_token" ON "app_steadfast"."consignments" USING btree ("label_token");--> statement-breakpoint
CREATE INDEX "consignments_cid" ON "app_steadfast"."consignments" USING btree ("instance","shop_id","consignment_id");--> statement-breakpoint
CREATE INDEX "consignments_ref" ON "app_steadfast"."consignments" USING btree ("instance","shop_id","reference");--> statement-breakpoint
CREATE UNIQUE INDEX "events_once" ON "app_steadfast"."events" USING btree ("instance","shop_id","order_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "hooks_shop" ON "app_steadfast"."hooks" USING btree ("instance","shop_id");