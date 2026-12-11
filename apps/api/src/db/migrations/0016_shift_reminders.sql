ALTER TABLE "shift_assignments" ADD COLUMN "reminded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "shift_reminders" boolean DEFAULT true NOT NULL;