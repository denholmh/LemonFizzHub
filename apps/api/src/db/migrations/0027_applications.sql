CREATE TYPE "public"."application_status" AS ENUM('new', 'accepted', 'declined');--> statement-breakpoint
CREATE TABLE "applications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"status" "application_status" DEFAULT 'new' NOT NULL,
	"business_name" text NOT NULL,
	"craft" text,
	"contact_name" text NOT NULL,
	"email" text NOT NULL,
	"phone" text,
	"shop_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"agreement_type_id" uuid,
	"starts_on" date,
	"links" text,
	"message" text,
	"business_id" uuid,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_agreement_type_id_agreement_types_id_fk" FOREIGN KEY ("agreement_type_id") REFERENCES "public"."agreement_types"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "applications" ADD CONSTRAINT "applications_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "applications_status_idx" ON "applications" USING btree ("status","created_at");