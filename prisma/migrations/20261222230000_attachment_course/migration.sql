-- AlterTable
ALTER TABLE "ai_attachments" ADD COLUMN "course_id" TEXT;

-- CreateIndex
CREATE INDEX "ai_attachments_course_id_idx" ON "ai_attachments"("course_id");

-- AddForeignKey
ALTER TABLE "ai_attachments" ADD CONSTRAINT "ai_attachments_course_id_fkey" FOREIGN KEY ("course_id") REFERENCES "courses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
