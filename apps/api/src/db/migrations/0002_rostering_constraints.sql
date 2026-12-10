-- Constraints Drizzle's schema can't express. Postgres enforces them, so no code path
-- (including a future one) can double-book a person or overlap a shop's blocks.
CREATE EXTENSION IF NOT EXISTS btree_gist;--> statement-breakpoint

-- Nobody can hold two overlapping active shifts, in any roster. "during" is the shift's
-- [start, end) range, so back-to-back shifts (one ends at 1pm, the next starts at 1pm) are fine.
ALTER TABLE "shift_assignments"
  ADD CONSTRAINT "shift_assignments_no_overlap"
  EXCLUDE USING gist ("user_id" WITH =, "during" WITH &&)
  WHERE ("status" = 'active');--> statement-breakpoint

-- A shop's trading blocks can't overlap, so each shift date falls in at most one block.
ALTER TABLE "blocks"
  ADD CONSTRAINT "blocks_no_overlap"
  EXCLUDE USING gist ("shop_id" WITH =, daterange("starts_on", "ends_on", '[]') WITH &&);
