-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "ai_job_id" TEXT;

-- AlterTable
ALTER TABLE "lessons" ADD COLUMN     "ai_written" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "reviewed_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "organizations" ALTER COLUMN "renews_on" SET DEFAULT (CURRENT_DATE + interval '1 year');

-- CreateTable
CREATE TABLE "ai_attachments" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "filename" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_attachments_org_id_idx" ON "ai_attachments"("org_id");
