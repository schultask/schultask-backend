-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('open', 'paid');

-- CreateEnum
CREATE TYPE "AddonStatus" AS ENUM ('requested', 'active');

-- AlterTable
ALTER TABLE "organizations" ADD COLUMN     "ai_drafting_enabled" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "ai_uploaded_documents_allowed" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "billing_interval" TEXT NOT NULL DEFAULT 'yearly',
ADD COLUMN     "contact_email" TEXT,
ADD COLUMN     "default_language" TEXT NOT NULL DEFAULT 'en',
ADD COLUMN     "default_quiz_pass_mark_pct" INTEGER NOT NULL DEFAULT 80,
ADD COLUMN     "default_reminders_on" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "logo_key" TEXT,
ADD COLUMN     "logo_updated_at" TIMESTAMP(3),
ADD COLUMN     "owner_id" TEXT,
ADD COLUMN     "plan_name" TEXT NOT NULL DEFAULT 'Team',
ADD COLUMN     "plan_price_cents" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "public_certificate_verification" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "renews_on" DATE NOT NULL DEFAULT (CURRENT_DATE + interval '1 year'),
ADD COLUMN     "retention_months" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "time_zone" TEXT NOT NULL DEFAULT 'Europe/Berlin';

-- CreateTable
CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "issued_on" DATE NOT NULL,
    "due_on" DATE NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "status" "InvoiceStatus" NOT NULL DEFAULT 'open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "addons" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "course_id" TEXT NOT NULL,
    "course_title" TEXT NOT NULL,
    "status" "AddonStatus" NOT NULL DEFAULT 'requested',
    "note" TEXT,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "activated_at" TIMESTAMP(3),

    CONSTRAINT "addons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seat_requests" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "requested_by" TEXT NOT NULL,
    "seats" INTEGER NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seat_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_draft_logs" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "course_id" TEXT,
    "course_title" TEXT NOT NULL,
    "created_by" TEXT NOT NULL,
    "used_uploaded_document" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_draft_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "invoices_org_id_issued_on_idx" ON "invoices"("org_id", "issued_on");

-- CreateIndex
CREATE UNIQUE INDEX "addons_org_id_course_id_key" ON "addons"("org_id", "course_id");

-- CreateIndex
CREATE INDEX "ai_draft_logs_org_id_created_at_idx" ON "ai_draft_logs"("org_id", "created_at");

-- AddForeignKey
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "addons" ADD CONSTRAINT "addons_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "seat_requests" ADD CONSTRAINT "seat_requests_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_draft_logs" ADD CONSTRAINT "ai_draft_logs_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing companies: the earliest admin counts as the owner.
UPDATE "organizations" o SET "owner_id" = (
  SELECT u."id" FROM "users" u
  JOIN "user_roles" ur ON ur."user_id" = u."id"
  JOIN "roles" r ON r."id" = ur."role_id"
  WHERE u."org_id" = o."id" AND r."name" = 'admin'
  ORDER BY u."created_at" LIMIT 1
);
