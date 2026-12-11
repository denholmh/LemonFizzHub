ALTER TYPE "public"."rule_kind" ADD VALUE 'prefer_hours_per_week';--> statement-breakpoint
ALTER TABLE "roster_rules" ADD COLUMN "self" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "roster_rules_self_key" ON "roster_rules" USING btree ("user_id","kind") WHERE "roster_rules"."self";