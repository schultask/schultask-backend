-- New companies start in German, the only language of the ready-made courses. Existing rows keep their value.
ALTER TABLE "organizations" ALTER COLUMN "default_language" SET DEFAULT 'de';
