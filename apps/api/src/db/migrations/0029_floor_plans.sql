ALTER TABLE "attachments" DROP CONSTRAINT "attachments_one_owner";--> statement-breakpoint
DROP INDEX "attachments_pending_idx";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "shop_plan_id" uuid;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "plan_x" integer;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "plan_y" integer;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "plan_w" integer;--> statement-breakpoint
ALTER TABLE "spaces" ADD COLUMN "plan_h" integer;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_shop_plan_id_shops_id_fk" FOREIGN KEY ("shop_plan_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_shop_plan_idx" ON "attachments" USING btree ("shop_plan_id");--> statement-breakpoint
CREATE INDEX "attachments_pending_idx" ON "attachments" USING btree ("uploader_id","created_at") WHERE "attachments"."message_id" is null and "attachments"."announcement_id" is null and "attachments"."article_id" is null and "attachments"."agreement_id" is null and "attachments"."business_document_id" is null and "attachments"."shop_plan_id" is null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_one_owner" CHECK (num_nonnulls("attachments"."message_id", "attachments"."announcement_id", "attachments"."article_id", "attachments"."agreement_id", "attachments"."business_document_id", "attachments"."shop_plan_id") <= 1);