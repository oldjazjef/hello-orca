ALTER TYPE "public"."agent_tool" ADD VALUE 'merge_change_set';--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "reviews_job_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_reviews_job_id_jobs_id_fk" FOREIGN KEY ("reviews_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_reviews_job_idx" ON "jobs" USING btree ("reviews_job_id");