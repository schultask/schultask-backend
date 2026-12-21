-- Enrollments that exist before repeating courses started their first run when they were created.
-- The column default (now) would hide every lesson and quiz attempt they already have.
UPDATE "enrollments" SET "cycle_started_at" = to_timestamp(0);
