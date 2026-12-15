BEGIN;

ALTER TABLE "clawhub_skills" ALTER COLUMN "slug" TYPE VARCHAR(500);
ALTER TABLE "clawhub_skill_sync_staging" ALTER COLUMN "slug" TYPE VARCHAR(500);

COMMIT;
