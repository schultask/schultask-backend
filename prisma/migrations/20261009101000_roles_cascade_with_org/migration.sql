-- A deleted company takes its custom roles with it (the default was SET NULL,
-- which would have turned them into global roles).
ALTER TABLE "roles" DROP CONSTRAINT "roles_org_id_fkey";
ALTER TABLE "roles" ADD CONSTRAINT "roles_org_id_fkey" FOREIGN KEY ("org_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
