-- CreateEnum
CREATE TYPE "LeaderboardPolicy" AS ENUM ('full_names', 'initials_only', 'opt_in');

-- CreateEnum
CREATE TYPE "NotificationType" AS ENUM ('assigned', 'due_soon', 'overdue', 'certificate_ready', 'course_published');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "leaderboard_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "leaderboard_policy" "LeaderboardPolicy" NOT NULL DEFAULT 'opt_in';

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "deleted_at" TIMESTAMP(3),
ADD COLUMN     "language" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN     "leaderboard_opt_in" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "notify_assignment_emails" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notify_reminders" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "notify_weekly_summary" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "type" "NotificationType" NOT NULL,
    "course_id" TEXT,
    "course_title" TEXT,
    "due_date" DATE,
    "link" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "read_at" TIMESTAMP(3),

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_user_id_created_at_idx" ON "notifications"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_user_id_type_course_id_due_date_key" ON "notifications"("user_id", "type", "course_id", "due_date");

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
