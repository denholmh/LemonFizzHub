CREATE TABLE "block_rent" (
	"block_id" uuid NOT NULL,
	"business_id" uuid NOT NULL,
	"adjustment_cents" integer DEFAULT 0 NOT NULL,
	"adjustment_note" text,
	"paid_cents" integer DEFAULT 0 NOT NULL,
	"paid_on" date,
	"payment_note" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "block_rent_block_id_business_id_pk" PRIMARY KEY("block_id","business_id"),
	CONSTRAINT "block_rent_paid_check" CHECK ("block_rent"."paid_cents" >= 0)
);
--> statement-breakpoint
ALTER TABLE "blocks" ADD COLUMN "rent_uplift_percent" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "block_rent" ADD CONSTRAINT "block_rent_block_id_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "block_rent" ADD CONSTRAINT "block_rent_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "block_rent" ADD CONSTRAINT "block_rent_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "block_rent_business_idx" ON "block_rent" USING btree ("business_id");--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_uplift_check" CHECK ("blocks"."rent_uplift_percent" between 0 and 200);