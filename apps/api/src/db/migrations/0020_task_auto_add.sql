ALTER TABLE "tasks" ADD COLUMN "auto_add" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD COLUMN "auto_skip" jsonb DEFAULT '[]'::jsonb NOT NULL;