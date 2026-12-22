-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "repeat_every_months" INTEGER;

-- AlterTable
ALTER TABLE "enrollments" ADD COLUMN     "cycle_started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "organizations" ALTER COLUMN "renews_on" SET DEFAULT (CURRENT_DATE + interval '1 year');
