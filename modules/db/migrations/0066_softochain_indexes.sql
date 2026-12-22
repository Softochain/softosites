CREATE INDEX "softochain_shops_status_trial_ends_idx" ON "softochain_shops" USING btree ("status","trial_ends_at");--> statement-breakpoint
CREATE INDEX "softochain_shops_status_purge_after_idx" ON "softochain_shops" USING btree ("status","purge_after");--> statement-breakpoint
CREATE INDEX "softochain_usage_day_idx" ON "softochain_usage" USING btree ("day");