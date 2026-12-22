-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "copied_from_id" TEXT,
ADD COLUMN     "license_terms" TEXT,
ADD COLUMN     "reviewed_on" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "is_catalog" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "renews_on" SET DEFAULT (CURRENT_DATE + interval '1 year');

-- CreateIndex
CREATE INDEX "courses_org_id_copied_from_id_idx" ON "courses"("org_id", "copied_from_id");
