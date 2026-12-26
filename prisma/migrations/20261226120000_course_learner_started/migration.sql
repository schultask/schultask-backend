-- A course is locked once any learner started it. A repeat cycle clears the enrollment, so the fact is kept on the course.
ALTER TABLE "courses" ADD COLUMN "learner_started_at" TIMESTAMP(3);

UPDATE "courses" c SET "learner_started_at" = now()
WHERE EXISTS (
  SELECT 1 FROM "enrollments" e
  WHERE e."course_id" = c."id"
    AND (e."started_at" IS NOT NULL OR e."status" <> 'not_started'
      OR EXISTS (SELECT 1 FROM "lesson_openings" o WHERE o."enrollment_id" = e."id"))
)
OR EXISTS (SELECT 1 FROM "certificates" x WHERE x."course_id" = c."id")
OR EXISTS (SELECT 1 FROM "learning_events" l WHERE l."object_type" = 'course' AND l."object_id" = c."id" AND l."verb" IN ('course_started', 'course_completed'));

-- Triggers, so that every way of starting (lesson open, enrollment update, event) counts.
CREATE FUNCTION "mark_course_started_by_enrollment"() RETURNS trigger AS $$
BEGIN
  UPDATE "courses" SET "learner_started_at" = now()
  WHERE "id" = (SELECT "course_id" FROM "enrollments" WHERE "id" = NEW."enrollment_id") AND "learner_started_at" IS NULL;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "lesson_openings_mark_course" AFTER INSERT ON "lesson_openings"
  FOR EACH ROW EXECUTE FUNCTION "mark_course_started_by_enrollment"();

CREATE FUNCTION "mark_course_started"() RETURNS trigger AS $$
BEGIN
  UPDATE "courses" SET "learner_started_at" = now() WHERE "id" = NEW."course_id" AND "learner_started_at" IS NULL;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "enrollments_mark_course" AFTER INSERT OR UPDATE ON "enrollments"
  FOR EACH ROW WHEN (NEW."started_at" IS NOT NULL OR NEW."status" <> 'not_started') EXECUTE FUNCTION "mark_course_started"();

CREATE FUNCTION "mark_course_started_by_event"() RETURNS trigger AS $$
BEGIN
  UPDATE "courses" SET "learner_started_at" = now() WHERE "id" = NEW."object_id" AND "learner_started_at" IS NULL;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

CREATE TRIGGER "learning_events_mark_course" AFTER INSERT ON "learning_events"
  FOR EACH ROW WHEN (NEW."object_type" = 'course' AND NEW."verb" = 'course_started') EXECUTE FUNCTION "mark_course_started_by_event"();
