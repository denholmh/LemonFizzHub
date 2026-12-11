CREATE TYPE "public"."agreement_frequency" AS ENUM('week', 'month', 'block', 'once');--> statement-breakpoint
CREATE TYPE "public"."agreement_status" AS ENUM('draft', 'active', 'ended');--> statement-breakpoint
CREATE TABLE "agreement_types" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"price_cents" integer,
	"frequency" "agreement_frequency" DEFAULT 'week' NOT NULL,
	"minutes_per_week" integer,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agreements" (
	"id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"shop_id" uuid NOT NULL,
	"space_id" uuid,
	"type_id" uuid NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"status" "agreement_status" DEFAULT 'active' NOT NULL,
	"price_cents" integer,
	"frequency" "agreement_frequency",
	"minutes_per_week" integer,
	"discount_percent" integer DEFAULT 0 NOT NULL,
	"signed_on" date,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agreements_dates_check" CHECK ("agreements"."ends_on" is null or "agreements"."ends_on" >= "agreements"."starts_on"),
	CONSTRAINT "agreements_discount_check" CHECK ("agreements"."discount_percent" between 0 and 100)
);
--> statement-breakpoint
CREATE TABLE "spaces" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"label" text NOT NULL,
	"kind" text,
	"size" text,
	"notes" text,
	"out_of_use" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_space_id_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."spaces"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_type_id_agreement_types_id_fk" FOREIGN KEY ("type_id") REFERENCES "public"."agreement_types"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agreements" ADD CONSTRAINT "agreements_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spaces" ADD CONSTRAINT "spaces_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agreement_types_name_key" ON "agreement_types" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "agreements_business_idx" ON "agreements" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "agreements_shop_idx" ON "agreements" USING btree ("shop_id","starts_on");--> statement-breakpoint
CREATE INDEX "agreements_space_idx" ON "agreements" USING btree ("space_id");--> statement-breakpoint
CREATE UNIQUE INDEX "spaces_shop_label_key" ON "spaces" USING btree ("shop_id",lower("label"));