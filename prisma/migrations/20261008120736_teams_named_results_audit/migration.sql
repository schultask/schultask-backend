/*
  Warnings:

  - You are about to drop the column `team_id` on the `users` table. All the data in the column will be lost.

*/
-- AlterTable
ALTER TABLE "audit_logs" ADD COLUMN     "object_id" TEXT,
ADD COLUMN     "object_type" TEXT;

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "managers_see_named_results" BOOLEAN NOT NULL DEFAULT false,
ALTER COLUMN "seat_limit" DROP NOT NULL,
ALTER COLUMN "seat_limit" DROP DEFAULT,
ALTER COLUMN "renews_on" SET DEFAULT (CURRENT_DATE + interval '1 year');

-- CreateTable
CREATE TABLE "team_members" (
    "team_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,

    CONSTRAINT "team_members_pkey" PRIMARY KEY ("team_id","user_id")
);

-- CreateIndex
CREATE INDEX "team_members_user_id_idx" ON "team_members"("user_id");

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_team_id_fkey" FOREIGN KEY ("team_id") REFERENCES "teams"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "team_members" ADD CONSTRAINT "team_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep everyone's current team, then drop the single-team column.
INSERT INTO "team_members" ("team_id", "user_id")
SELECT "team_id", "id" FROM "users" WHERE "team_id" IS NOT NULL;

ALTER TABLE "users" DROP CONSTRAINT "users_team_id_fkey";
ALTER TABLE "users" DROP COLUMN "team_id";

-- No seat limit is enforced: clear the old default of 50.
UPDATE "organizations" SET "seat_limit" = NULL;

-- Audit entries cannot be edited (FA5.2.7). Deleting stays possible only
-- together with the whole organisation.
CREATE FUNCTION audit_logs_no_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs entries cannot be changed';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE ON "audit_logs"
FOR EACH ROW EXECUTE FUNCTION audit_logs_no_update();
