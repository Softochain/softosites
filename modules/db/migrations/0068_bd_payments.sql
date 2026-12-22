CREATE TABLE "cod_policies" (
	"shop_id" text PRIMARY KEY NOT NULL,
	"cod_method_ids" uuid[] DEFAULT '{}' NOT NULL,
	"advance_method_id" uuid,
	"advance_mode" text DEFAULT 'none' NOT NULL,
	"advance_percent" integer DEFAULT 0 NOT NULL,
	"advance_fixed_cents" integer DEFAULT 0 NOT NULL,
	"max_cod_cents" integer,
	"require_advance_first_order" boolean DEFAULT false NOT NULL,
	"require_advance_above_cents" integer,
	"blocked_phones" text[] DEFAULT '{}' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_risk_assessments" (
	"order_id" uuid NOT NULL,
	"shop_id" text NOT NULL,
	"flags" text[] DEFAULT '{}' NOT NULL,
	"decision" text NOT NULL,
	"advance_cents" integer DEFAULT 0 NOT NULL,
	"cod_cents" integer DEFAULT 0 NOT NULL,
	"advance_method_id" uuid,
	"phone" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_risk_assessments_order_id_pk" PRIMARY KEY("order_id")
);
--> statement-breakpoint
ALTER TABLE "payment_methods" ADD COLUMN "reconcile_session_url" text;--> statement-breakpoint
ALTER TABLE "payment_sessions" ADD COLUMN "reconciled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "cod_policies" ADD CONSTRAINT "cod_policies_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cod_policies" ADD CONSTRAINT "cod_policies_advance_method_id_payment_methods_id_fk" FOREIGN KEY ("advance_method_id") REFERENCES "public"."payment_methods"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_risk_assessments" ADD CONSTRAINT "order_risk_assessments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_risk_assessments" ADD CONSTRAINT "order_risk_assessments_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "order_risk_shop_idx" ON "order_risk_assessments" USING btree ("shop_id","created_at");