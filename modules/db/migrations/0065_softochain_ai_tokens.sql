ALTER TABLE "softochain_usage" ADD COLUMN "ai_input_tokens" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "softochain_usage" ADD COLUMN "ai_output_tokens" integer DEFAULT 0 NOT NULL;