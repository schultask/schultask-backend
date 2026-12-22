-- CreateEnum
CREATE TYPE "AssignmentTargetKind" AS ENUM ('team', 'everyone', 'people');

-- AlterTable
ALTER TABLE "assignments" ADD COLUMN     "remind_days_before" INTEGER,
ADD COLUMN     "target_kind" "AssignmentTargetKind" NOT NULL DEFAULT 'people',
ADD COLUMN     "target_label" TEXT NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE "invites" ADD COLUMN     "team_id" TEXT;

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "team_id" TEXT;

-- CreateTable
CREATE TABLE "teams" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "teams_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "teams_org_id_name_key" ON "teams"("org_id", "name");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invites" ADD CONSTRAINT "invites_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "teams" ADD CONSTRAINT "teams_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
