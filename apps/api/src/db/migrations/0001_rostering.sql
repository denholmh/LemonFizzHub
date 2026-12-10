CREATE TYPE "public"."assignment_source" AS ENUM('allocated', 'claimed', 'swap', 'own_replacement', 'paid_cover', 'lfc_cover');--> statement-breakpoint
CREATE TYPE "public"."assignment_status" AS ENUM('active', 'ended');--> statement-breakpoint
CREATE TYPE "public"."availability_mode" AS ENUM('any', 'between', 'none');--> statement-breakpoint
CREATE TYPE "public"."roster_kind" AS ENUM('shop', 'custom');--> statement-breakpoint
CREATE TYPE "public"."shift_status" AS ENUM('draft', 'published', 'cancelled');--> statement-breakpoint
CREATE TABLE "availability_exceptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"date" date NOT NULL,
	"mode" "availability_mode" NOT NULL,
	"starts_at" text,
	"ends_at" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "availability_exceptions_window_check" CHECK ("availability_exceptions"."mode" <> 'between' or ("availability_exceptions"."starts_at" is not null and "availability_exceptions"."ends_at" is not null and "availability_exceptions"."ends_at" > "availability_exceptions"."starts_at"))
);
--> statement-breakpoint
CREATE TABLE "availability_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"note" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "availability_weekly" (
	"user_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"mode" "availability_mode" NOT NULL,
	"starts_at" text,
	"ends_at" text,
	CONSTRAINT "availability_weekly_user_id_weekday_pk" PRIMARY KEY("user_id","weekday"),
	CONSTRAINT "availability_weekly_weekday_check" CHECK ("availability_weekly"."weekday" between 1 and 7),
	CONSTRAINT "availability_weekly_window_check" CHECK ("availability_weekly"."mode" <> 'between' or ("availability_weekly"."starts_at" is not null and "availability_weekly"."ends_at" is not null and "availability_weekly"."ends_at" > "availability_weekly"."starts_at"))
);
--> statement-breakpoint
CREATE TABLE "blocks" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date NOT NULL,
	"renewal_deadline" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blocks_dates_check" CHECK ("blocks"."ends_on" >= "blocks"."starts_on")
);
--> statement-breakpoint
CREATE TABLE "group_members" (
	"group_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_members_group_id_user_id_pk" PRIMARY KEY("group_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "groups" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hour_commitments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"business_id" uuid NOT NULL,
	"block_id" uuid NOT NULL,
	"required_minutes" integer NOT NULL,
	"note" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hour_commitments_minutes_check" CHECK ("hour_commitments"."required_minutes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "opening_hour_overrides" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shop_id" uuid NOT NULL,
	"date" date NOT NULL,
	"closed" boolean DEFAULT false NOT NULL,
	"opens_at" text,
	"closes_at" text,
	"staff" integer,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "opening_hour_overrides_times_check" CHECK ("opening_hour_overrides"."closed" or ("opening_hour_overrides"."opens_at" is not null and "opening_hour_overrides"."closes_at" is not null and "opening_hour_overrides"."closes_at" > "opening_hour_overrides"."opens_at"))
);
--> statement-breakpoint
CREATE TABLE "opening_hours" (
	"shop_id" uuid NOT NULL,
	"weekday" integer NOT NULL,
	"opens_at" text NOT NULL,
	"closes_at" text NOT NULL,
	"staff" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "opening_hours_shop_id_weekday_pk" PRIMARY KEY("shop_id","weekday"),
	CONSTRAINT "opening_hours_weekday_check" CHECK ("opening_hours"."weekday" between 1 and 7),
	CONSTRAINT "opening_hours_times_check" CHECK ("opening_hours"."closes_at" > "opening_hours"."opens_at")
);
--> statement-breakpoint
CREATE TABLE "roster_access" (
	"id" uuid PRIMARY KEY NOT NULL,
	"roster_id" uuid NOT NULL,
	"group_id" uuid,
	"business_id" uuid,
	"can_claim" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "roster_access_target_key" UNIQUE NULLS NOT DISTINCT("roster_id","group_id","business_id"),
	CONSTRAINT "roster_access_one_target_check" CHECK (num_nonnulls("roster_access"."group_id", "roster_access"."business_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "roster_changes" (
	"id" uuid PRIMARY KEY NOT NULL,
	"roster_id" uuid NOT NULL,
	"shift_id" uuid,
	"actor_id" uuid,
	"action" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "rosters" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" "roster_kind" NOT NULL,
	"shop_id" uuid,
	"venue" text,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rosters_shop_kind_check" CHECK ("rosters"."kind" <> 'shop' or "rosters"."shop_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "shift_assignments" (
	"id" uuid PRIMARY KEY NOT NULL,
	"shift_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"business_id" uuid,
	"credited_shop_id" uuid,
	"credit_note" text,
	"source" "assignment_source" DEFAULT 'allocated' NOT NULL,
	"status" "assignment_status" DEFAULT 'active' NOT NULL,
	"during" "tstzrange" NOT NULL,
	"acknowledged_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"end_reason" text
);
--> statement-breakpoint
CREATE TABLE "shifts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"roster_id" uuid NOT NULL,
	"shop_id" uuid,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" "shift_status" DEFAULT 'draft' NOT NULL,
	"open" boolean DEFAULT false NOT NULL,
	"locked" boolean DEFAULT false NOT NULL,
	"notes" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"published_at" timestamp with time zone,
	CONSTRAINT "shifts_times_check" CHECK ("shifts"."ends_at" > "shifts"."starts_at")
);
--> statement-breakpoint
ALTER TABLE "availability_exceptions" ADD CONSTRAINT "availability_exceptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_profiles" ADD CONSTRAINT "availability_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "availability_weekly" ADD CONSTRAINT "availability_weekly_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blocks" ADD CONSTRAINT "blocks_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hour_commitments" ADD CONSTRAINT "hour_commitments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hour_commitments" ADD CONSTRAINT "hour_commitments_block_id_blocks_id_fk" FOREIGN KEY ("block_id") REFERENCES "public"."blocks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hour_commitments" ADD CONSTRAINT "hour_commitments_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_hour_overrides" ADD CONSTRAINT "opening_hour_overrides_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "opening_hours" ADD CONSTRAINT "opening_hours_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_access" ADD CONSTRAINT "roster_access_roster_id_rosters_id_fk" FOREIGN KEY ("roster_id") REFERENCES "public"."rosters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_access" ADD CONSTRAINT "roster_access_group_id_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_access" ADD CONSTRAINT "roster_access_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_changes" ADD CONSTRAINT "roster_changes_roster_id_rosters_id_fk" FOREIGN KEY ("roster_id") REFERENCES "public"."rosters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "roster_changes" ADD CONSTRAINT "roster_changes_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rosters" ADD CONSTRAINT "rosters_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_assignments" ADD CONSTRAINT "shift_assignments_shift_id_shifts_id_fk" FOREIGN KEY ("shift_id") REFERENCES "public"."shifts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_assignments" ADD CONSTRAINT "shift_assignments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_assignments" ADD CONSTRAINT "shift_assignments_business_id_businesses_id_fk" FOREIGN KEY ("business_id") REFERENCES "public"."businesses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_assignments" ADD CONSTRAINT "shift_assignments_credited_shop_id_shops_id_fk" FOREIGN KEY ("credited_shop_id") REFERENCES "public"."shops"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_assignments" ADD CONSTRAINT "shift_assignments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shift_assignments" ADD CONSTRAINT "shift_assignments_ended_by_users_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_roster_id_rosters_id_fk" FOREIGN KEY ("roster_id") REFERENCES "public"."rosters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_shop_id_shops_id_fk" FOREIGN KEY ("shop_id") REFERENCES "public"."shops"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shifts" ADD CONSTRAINT "shifts_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "availability_exceptions_user_date_key" ON "availability_exceptions" USING btree ("user_id","date");--> statement-breakpoint
CREATE INDEX "blocks_shop_idx" ON "blocks" USING btree ("shop_id","starts_on");--> statement-breakpoint
CREATE INDEX "group_members_user_idx" ON "group_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "groups_name_key" ON "groups" USING btree ("name");--> statement-breakpoint
CREATE UNIQUE INDEX "hour_commitments_business_block_key" ON "hour_commitments" USING btree ("business_id","block_id");--> statement-breakpoint
CREATE INDEX "hour_commitments_block_idx" ON "hour_commitments" USING btree ("block_id");--> statement-breakpoint
CREATE UNIQUE INDEX "opening_hour_overrides_shop_date_key" ON "opening_hour_overrides" USING btree ("shop_id","date");--> statement-breakpoint
CREATE INDEX "roster_changes_roster_idx" ON "roster_changes" USING btree ("roster_id","id");--> statement-breakpoint
CREATE INDEX "roster_changes_shift_idx" ON "roster_changes" USING btree ("shift_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rosters_shop_roster_key" ON "rosters" USING btree ("shop_id") WHERE kind = 'shop';--> statement-breakpoint
CREATE UNIQUE INDEX "shift_assignments_active_shift_key" ON "shift_assignments" USING btree ("shift_id") WHERE status = 'active';--> statement-breakpoint
CREATE INDEX "shift_assignments_user_idx" ON "shift_assignments" USING btree ("user_id","status");--> statement-breakpoint
CREATE INDEX "shift_assignments_business_idx" ON "shift_assignments" USING btree ("business_id");--> statement-breakpoint
CREATE INDEX "shifts_roster_time_idx" ON "shifts" USING btree ("roster_id","starts_at");--> statement-breakpoint
CREATE INDEX "shifts_shop_time_idx" ON "shifts" USING btree ("shop_id","starts_at");