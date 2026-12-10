CREATE TYPE "public"."rule_kind" AS ENUM('max_shift', 'min_shift', 'max_shifts_per_week', 'max_hours_per_week', 'rest_days', 'earliest_start', 'latest_finish');--> statement-breakpoint
CREATE TABLE "roster_rules" (
	"id" uuid PRIMARY KEY NOT NULL,
	"kind" "rule_kind" NOT NULL,
	"value" integer NOT NULL,
	"user_id" uuid,
	"business_id" uuid,
	"shop_id" uuid,
	"reason" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roster_rules_target_check" CHECK (num_nonnulls("roster_rules"."user_id", "roster_rules"."business_id") <= 1)
);
--> statement-breakpoint
ALTER TABLE "roster_rules" ADD CONSTRAINT "roster_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_rules" ADD CONSTRAINT "roster_rules_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_rules" ADD CONSTRAINT "roster_rules_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_rules" ADD CONSTRAINT "roster_rules_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "roster_rules_shop_idx" ON "roster_rules" USING btree ("shop_id");--> statement-breakpoint
CREATE INDEX "roster_rules_user_idx" ON "roster_rules" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "roster_rules_business_idx" ON "roster_rules" USING btree ("business_id");