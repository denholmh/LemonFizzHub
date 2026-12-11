CREATE TYPE "public"."business_document_kind" AS ENUM('insurance', 'licence', 'certificate', 'other');--> statement-breakpoint
CREATE TABLE "business_documents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"kind" "business_document_kind" NOT NULL,
	"title" text,
	"expires_on" date,
	"uploaded_by" uuid,
	"reminded_at" timestamp with time zone,
	"expired_notice_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_one_owner";--> statement-breakpoint
DROP INDEX "attachments_pending_idx";--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "business_document_id" uuid;--> statement-breakpoint
ALTER TABLE "business_documents" ADD CONSTRAINT "business_documents_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_documents" ADD CONSTRAINT "business_documents_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "business_documents_business_idx" ON "business_documents" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "business_documents_expiry_idx" ON "business_documents" USING btree ("expires_on");--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_business_document_id_business_documents_id_fk" FOREIGN KEY ("business_document_id") REFERENCES "public"."business_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_business_document_idx" ON "attachments" USING btree ("business_document_id","position");--> statement-breakpoint
CREATE INDEX "attachments_pending_idx" ON "attachments" USING btree ("uploader_id","created_at") WHERE "attachments"."message_id" is null and "attachments"."announcement_id" is null and "attachments"."article_id" is null and "attachments"."agreement_id" is null and "attachments"."business_document_id" is null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_one_owner" CHECK (num_nonnulls("attachments"."message_id", "attachments"."announcement_id", "attachments"."article_id", "attachments"."agreement_id", "attachments"."business_document_id") <= 1);