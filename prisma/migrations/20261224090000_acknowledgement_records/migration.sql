-- CreateTable
CREATE TABLE "acknowledgements" (
    "id" TEXT NOT NULL,
    "org_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "course_id" TEXT NOT NULL,
    "course_title" TEXT NOT NULL,
    "course_version" INTEGER NOT NULL,
    "block_id" TEXT NOT NULL,
    "statement" TEXT NOT NULL,
    "confirmed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "acknowledgements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "acknowledgements_org_id_idx" ON "acknowledgements"("org_id");

-- CreateIndex
CREATE INDEX "acknowledgements_user_id_idx" ON "acknowledgements"("user_id");

-- AddForeignKey
ALTER TABLE "acknowledgements" ADD CONSTRAINT "acknowledgements_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "acknowledgements" ADD CONSTRAINT "acknowledgements_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Confirmations made before this table existed, as far as they are still known. The words are the block's
-- current text, which is the only copy left.
INSERT INTO "acknowledgements" ("id", "org_id", "user_id", "course_id", "course_title", "course_version", "block_id", "statement", "confirmed_at")
SELECT gen_random_uuid(), c."org_id", e."user_id", c."id", c."title", c."version", b."id", COALESCE(b."content_json"->>'text', ''), bc."completed_at"
FROM "block_completions" bc
JOIN "enrollments" e ON e."id" = bc."enrollment_id"
JOIN "lesson_blocks" b ON b."id" = bc."block_id" AND b."type" = 'acknowledgement'
JOIN "courses" c ON c."id" = e."course_id";
