DROP INDEX "attachments_pending_idx";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "announcement_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "article_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_announcement_id_announcements_id_fk" FOREIGN KEY ("announcement_id") REFERENCES "public"."announcements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_article_id_knowledge_articles_id_fk" FOREIGN KEY ("article_id") REFERENCES "public"."knowledge_articles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_announcement_idx" ON "attachments" USING btree ("announcement_id","position");--> statement-breakpoint
CREATE INDEX "attachments_article_idx" ON "attachments" USING btree ("article_id","position");--> statement-breakpoint
CREATE INDEX "attachments_pending_idx" ON "attachments" USING btree ("uploader_id","created_at") WHERE "attachments"."message_id" is null and "attachments"."announcement_id" is null and "attachments"."article_id" is null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_one_owner" CHECK (num_nonnulls("attachments"."message_id", "attachments"."announcement_id", "attachments"."article_id") <= 1);