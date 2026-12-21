ALTER TABLE "change_sets" ADD COLUMN "approval_requested_at" timestamp with time zone;--> statement-breakpoint
-- Change sets that were already ready before this column existed have been announced; do not ask again.
UPDATE "change_sets" SET "approval_requested_at" = "created_at"
WHERE "status" = 'open'
  AND EXISTS (SELECT 1 FROM "job_repositories" r WHERE r."job_id" = "change_sets"."job_id" AND r."pushed")
  AND NOT EXISTS (SELECT 1 FROM "job_repositories" r WHERE r."job_id" = "change_sets"."job_id" AND r."pushed" AND (r."pr_state" IS DISTINCT FROM 'open' OR r."mergeable" IS NOT TRUE));
