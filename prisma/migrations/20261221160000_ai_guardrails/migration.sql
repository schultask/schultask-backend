-- AlterTable
ALTER TABLE "organizations" ADD COLUMN "ai_guardrails" JSONB;

-- CreateTable
CREATE TABLE "ai_guardrail_events" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "detail" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ai_guardrail_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ai_guardrail_events_org_id_created_at_idx" ON "ai_guardrail_events"("org_id", "created_at");

-- AddForeignKey
ALTER TABLE "ai_guardrail_events" ADD CONSTRAINT "ai_guardrail_events_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
