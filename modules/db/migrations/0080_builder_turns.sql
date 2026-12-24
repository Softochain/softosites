CREATE TABLE "softochain_builder_turns" (
	"id" text PRIMARY KEY NOT NULL,
	"shop_id" text NOT NULL,
	"role" text NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'ok' NOT NULL,
	"kind" text,
	"attachments" jsonb,
	"theme_copy_id" text,
	"before" jsonb,
	"after" jsonb,
	"user_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "softochain_builder_turns" ADD CONSTRAINT "softochain_builder_turns_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "softochain_builder_turns" ADD CONSTRAINT "softochain_builder_turns_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "softochain_builder_turns_shop_idx" ON "softochain_builder_turns" USING btree ("shop_id","created_at");