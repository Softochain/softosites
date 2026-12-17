CREATE TABLE "softochain_idempotency" (
	"key" text PRIMARY KEY NOT NULL,
	"request_hash" text NOT NULL,
	"status" integer NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "softochain_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "softochain_shops" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"project_no" integer,
	"kind" text DEFAULT 'store' NOT NULL,
	"status" text DEFAULT 'trial' NOT NULL,
	"plan" text DEFAULT 'none' NOT NULL,
	"prompt" text,
	"trial_ends_at" timestamp,
	"activated_at" timestamp,
	"suspended_at" timestamp,
	"terminated_at" timestamp,
	"purge_after" timestamp,
	"owner_ref" text,
	"owner_user_id" text,
	"order_id" integer,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "softochain_sso_tokens" (
	"jti" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp NOT NULL
);
--> statement-breakpoint
CREATE TABLE "softochain_usage" (
	"shop_id" text NOT NULL,
	"day" text NOT NULL,
	"ai_builds" integer DEFAULT 0 NOT NULL,
	"ai_edits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "softochain_usage_shop_id_day_pk" PRIMARY KEY("shop_id","day")
);
--> statement-breakpoint
ALTER TABLE "softochain_shops" ADD CONSTRAINT "softochain_shops_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "softochain_shops" ADD CONSTRAINT "softochain_shops_owner_user_id_user_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "softochain_usage" ADD CONSTRAINT "softochain_usage_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "softochain_shops_project_no_idx" ON "softochain_shops" USING btree ("project_no");