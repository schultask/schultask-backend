-- CreateEnum
CREATE TYPE "CourseCategory" AS ENUM ('data_protection', 'security', 'safety', 'ai_at_work', 'hr_and_law');

-- CreateEnum
CREATE TYPE "Difficulty" AS ENUM ('beginner', 'intermediate', 'advanced');

-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "category" "CourseCategory" NOT NULL DEFAULT 'data_protection',
ADD COLUMN     "difficulty" "Difficulty" NOT NULL DEFAULT 'beginner',
ADD COLUMN     "languages" TEXT[] DEFAULT ARRAY['en']::TEXT[],
ADD COLUMN     "learning_outcomes" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "topic_tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "lessons" ADD COLUMN     "duration_minutes" INTEGER NOT NULL DEFAULT 5,
ADD COLUMN     "required" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "lesson_notes" (
    "user_id" TEXT NOT NULL,
    "lesson_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "lesson_notes_pkey" PRIMARY KEY ("user_id","lesson_id")
);

-- AddForeignKey
ALTER TABLE "lesson_notes" ADD CONSTRAINT "lesson_notes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lesson_notes" ADD CONSTRAINT "lesson_notes_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;
