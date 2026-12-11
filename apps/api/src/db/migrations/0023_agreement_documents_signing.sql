ALTER TABLE "attachments" DROP CONSTRAINT "attachments_one_owner";--> statement-breakpoint
DROP INDEX "attachments_pending_idx";--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "signature_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "signed_by" uuid;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "signed_name" text;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "signed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agreements" ADD COLUMN "signed_ip" text;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "agreement_id" uuid;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_signed_by_users_id_fk" FOREIGN KEY ("signed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_agreement_id_agreements_id_fk" FOREIGN KEY ("agreement_id") REFERENCES "public"."agreements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_agreement_idx" ON "attachments" USING btree ("agreement_id","position");--> statement-breakpoint
CREATE INDEX "attachments_pending_idx" ON "attachments" USING btree ("uploader_id","created_at") WHERE "attachments"."message_id" is null and "attachments"."announcement_id" is null and "attachments"."article_id" is null and "attachments"."agreement_id" is null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_one_owner" CHECK (num_nonnulls("attachments"."message_id", "attachments"."announcement_id", "attachments"."article_id", "attachments"."agreement_id") <= 1);