-- DropIndex
DROP INDEX "courses_org_id_copied_from_id_idx";

-- CreateIndex
CREATE UNIQUE INDEX "courses_org_id_copied_from_id_key" ON "courses"("org_id", "copied_from_id");
