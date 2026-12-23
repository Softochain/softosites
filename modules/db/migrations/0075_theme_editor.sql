CREATE TABLE "shop_saved_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"theme_id" text NOT NULL,
	"name" text NOT NULL,
	"section" jsonb NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shop_template_assignments" (
	"shop_id" text NOT NULL,
	"resource_type" text NOT NULL,
	"resource_id" text NOT NULL,
	"template" text NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "shop_template_assignments_shop_id_resource_type_resource_id_pk" PRIMARY KEY("shop_id","resource_type","resource_id")
);
--> statement-breakpoint
CREATE TABLE "shop_theme_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shop_id" text NOT NULL,
	"copy_id" uuid NOT NULL,
	"document" jsonb NOT NULL,
	"published_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "shop_saved_sections" ADD CONSTRAINT "shop_saved_sections_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_template_assignments" ADD CONSTRAINT "shop_template_assignments_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_theme_versions" ADD CONSTRAINT "shop_theme_versions_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shop_theme_versions" ADD CONSTRAINT "shop_theme_versions_copy_id_shop_themes_id_fk" FOREIGN KEY ("copy_id") REFERENCES "public"."shop_themes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "shop_saved_sections_shop_idx" ON "shop_saved_sections" USING btree ("shop_id","theme_id");--> statement-breakpoint
CREATE INDEX "shop_template_assignments_template_idx" ON "shop_template_assignments" USING btree ("shop_id","template");--> statement-breakpoint
CREATE INDEX "shop_theme_versions_copy_idx" ON "shop_theme_versions" USING btree ("copy_id","published_at");