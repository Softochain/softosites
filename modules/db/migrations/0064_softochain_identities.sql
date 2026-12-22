CREATE TABLE "softochain_identities" (
	"user_id" text PRIMARY KEY NOT NULL,
	"owner_ref" text NOT NULL,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "softochain_identities_owner_ref_unique" UNIQUE("owner_ref")
);
--> statement-breakpoint
ALTER TABLE "softochain_identities" ADD CONSTRAINT "softochain_identities_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Existing owners were bound by the provisioning path that created their shops: keep that binding (one user per ref, the oldest shop wins)
INSERT INTO "softochain_identities" ("user_id", "owner_ref")
SELECT DISTINCT ON ("owner_ref") "owner_user_id", "owner_ref" FROM "softochain_shops"
WHERE "owner_ref" IS NOT NULL AND "owner_user_id" IS NOT NULL
ORDER BY "owner_ref", "created_at"
ON CONFLICT DO NOTHING;
