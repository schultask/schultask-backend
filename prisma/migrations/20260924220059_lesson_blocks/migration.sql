-- CreateTable
CREATE TABLE "lesson_blocks" (
    "id" TEXT NOT NULL,
    "lesson_id" TEXT NOT NULL,
    "type" "LessonContentType" NOT NULL,
    "content_url" TEXT,
    "content_key" TEXT,
    "content_json" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "lesson_blocks_pkey" PRIMARY KEY ("id")
);

-- AddForeignKey
ALTER TABLE "lesson_blocks" ADD CONSTRAINT "lesson_blocks_lesson_id_fkey" FOREIGN KEY ("lesson_id") REFERENCES "lessons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: one block per existing lesson, carrying over its content
-- columns verbatim (including content_key, so uploaded image/video objects
-- in MinIO stay reachable). No pgcrypto/uuid-ossp extension is installed in
-- this database (confirmed against the init migration, which never calls
-- gen_random_uuid()/uuid_generate_v4()), so ids are generated with the
-- extension-free md5(random())::uuid idiom instead.
INSERT INTO "lesson_blocks" ("id", "lesson_id", "type", "content_url", "content_key", "content_json", "sort_order")
SELECT
    md5(random()::text || clock_timestamp()::text)::uuid,
    "id",
    "content_type",
    "content_url",
    "content_key",
    "content_json",
    0
FROM "lessons";

-- AlterTable: content now lives on lesson_blocks, not lessons directly.
ALTER TABLE "lessons"
    DROP COLUMN "content_type",
    DROP COLUMN "content_url",
    DROP COLUMN "content_key",
    DROP COLUMN "content_json";
