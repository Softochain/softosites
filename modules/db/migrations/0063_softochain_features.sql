ALTER TABLE "softochain_shops" ADD COLUMN "category" text DEFAULT 'ecommerce' NOT NULL;--> statement-breakpoint
ALTER TABLE "softochain_shops" ADD COLUMN "features" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "softochain_shops" ADD COLUMN "feature_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL;