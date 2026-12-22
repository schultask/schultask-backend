-- AlterTable
ALTER TABLE "courses" ADD COLUMN     "certificate_valid_months" INTEGER DEFAULT 12,
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;
