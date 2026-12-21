-- AlterTable
ALTER TABLE "organizations" ALTER COLUMN "renews_on" SET DEFAULT (CURRENT_DATE + interval '1 year');

-- CreateTable
CREATE TABLE "quiz_attempt_grants" (
    "id" TEXT NOT NULL,
    "enrollment_id" TEXT NOT NULL,
    "block_id" TEXT NOT NULL,
    "extra_attempts" INTEGER NOT NULL,
    "reason" TEXT,
    "granted_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quiz_attempt_grants_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "quiz_attempt_grants_enrollment_id_block_id_idx" ON "quiz_attempt_grants"("enrollment_id", "block_id");

-- AddForeignKey
ALTER TABLE "quiz_attempt_grants" ADD CONSTRAINT "quiz_attempt_grants_enrollment_id_fkey" FOREIGN KEY ("enrollment_id") REFERENCES "enrollments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quiz_attempt_grants" ADD CONSTRAINT "quiz_attempt_grants_block_id_fkey" FOREIGN KEY ("block_id") REFERENCES "lesson_blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "quiz_attempt_grants" ADD CONSTRAINT "quiz_attempt_grants_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
