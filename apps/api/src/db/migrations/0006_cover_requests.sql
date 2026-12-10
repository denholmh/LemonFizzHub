CREATE TYPE "public"."cover_option" AS ENUM('swap', 'replacement', 'paid', 'lfc');--> statement-breakpoint
CREATE TYPE "public"."cover_status" AS ENUM('pending', 'escalated', 'accepted', 'declined', 'withdrawn', 'resolved');--> statement-breakpoint
CREATE TABLE "cover_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shift_id" uuid NOT NULL,
	"assignment_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"option" "cover_option" NOT NULL,
	"target_user_id" uuid,
	"target_shift_id" uuid,
	"note" text,
	"deadline" timestamp with time zone NOT NULL,
	"status" "cover_status" DEFAULT 'pending' NOT NULL,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_assignment_id_shift_assignments_id_fk" FOREIGN KEY ("assignment_id") REFERENCES "public"."shift_assignments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_target_shift_id_shifts_id_fk" FOREIGN KEY ("target_shift_id") REFERENCES "public"."shifts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cover_requests" ADD CONSTRAINT "cover_requests_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cover_requests_open_key" ON "cover_requests" USING btree ("assignment_id") WHERE status in ('pending', 'escalated');--> statement-breakpoint
CREATE INDEX "cover_requests_requester_idx" ON "cover_requests" USING btree ("requester_id","created_at");--> statement-breakpoint
CREATE INDEX "cover_requests_target_idx" ON "cover_requests" USING btree ("target_user_id");--> statement-breakpoint
CREATE INDEX "cover_requests_open_idx" ON "cover_requests" USING btree ("status","deadline");