-- CreateTable
CREATE TABLE "block_completions" (
    "enrollment_id" TEXT NOT NULL,
    "block_id" TEXT NOT NULL,
    "completed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "block_completions_pkey" PRIMARY KEY ("enrollment_id","block_id")
);

-- AddForeignKey
ALTER TABLE "block_completions" ADD CONSTRAINT "block_completions_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "block_completions" ADD CONSTRAINT "block_completions_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "lesson_blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: quiz blocks already passed (from the quiz_submitted events the server wrote).
INSERT INTO "block_completions" ("enrollment_id", "block_id", "completed_at")
SELECT e."id", b."id", MIN(ev."created_at")
FROM "learning_events" ev
JOIN "lesson_blocks" b ON b."id" = ev."object_id"
JOIN "lessons" l ON l."id" = b."lesson_id"
JOIN "modules" m ON m."id" = l."module_id"
JOIN "enrollments" e ON e."course_id" = m."course_id" AND e."user_id" = ev."user_id"
WHERE ev."verb" = 'quiz_submitted' AND (ev."result"->>'passed')::boolean IS TRUE
GROUP BY e."id", b."id";
