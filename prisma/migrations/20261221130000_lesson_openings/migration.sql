-- CreateTable
CREATE TABLE "lesson_openings" (
    "enrollment_id" TEXT NOT NULL,
    "lesson_id" TEXT NOT NULL,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lesson_openings_pkey" PRIMARY KEY ("enrollment_id","lesson_id")
);

-- AddForeignKey
ALTER TABLE "lesson_openings" ADD CONSTRAINT "lesson_openings_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_openings" ADD CONSTRAINT "lesson_openings_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
