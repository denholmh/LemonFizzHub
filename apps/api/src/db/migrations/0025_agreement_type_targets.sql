CREATE TYPE "public"."target_kind" AS ENUM('everyone', 'shop', 'group', 'business', 'person', 'agreement_type');--> statement-breakpoint
ALTER TABLE "form_assignment_targets" ALTER COLUMN "kind" SET DATA TYPE "public"."target_kind" USING "kind"::text::"public"."target_kind";--> statement-breakpoint
ALTER TABLE "task_targets" ALTER COLUMN "kind" SET DATA TYPE "public"."target_kind" USING "kind"::text::"public"."target_kind";--> statement-breakpoint
ALTER TABLE "form_assignment_targets" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "task_targets" ADD COLUMN "shop_id" uuid;--> statement-breakpoint
ALTER TABLE "form_assignment_targets" ADD CONSTRAINT "form_assignment_targets_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task_targets" ADD CONSTRAINT "task_targets_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;