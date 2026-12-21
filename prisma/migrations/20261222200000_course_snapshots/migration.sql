-- CreateTable
CREATE TABLE "course_snapshots" (
    "id" TEXT NOT NULL,
    "course_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tree" JSONB NOT NULL,
    "module_count" INTEGER NOT NULL,
    "lesson_count" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "course_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "course_snapshots_course_id_created_at_idx" ON "course_snapshots"("course_id", "created_at");

-- AddForeignKey
ALTER TABLE "course_snapshots" ADD CONSTRAINT "course_snapshots_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
