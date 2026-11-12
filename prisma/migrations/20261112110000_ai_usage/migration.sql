-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "ai_monthly_limit" INTEGER DEFAULT 500;

-- CreateTable
CREATE TABLE "ai_usage" (
    "org_id" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "kind" TEXT NOT NULL,
    "requests" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ai_usage_pkey" PRIMARY KEY ("org_id","month","kind")
);
