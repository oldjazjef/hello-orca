ALTER TYPE "public"."agent_tool" ADD VALUE 'retry_job';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'release_job';--> statement-breakpoint
DROP INDEX "jobs_project_number_unique";--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "attempt" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "recovers_job_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_recovers_job_id_jobs_id_fk" FOREIGN KEY ("recovers_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_project_number_attempt_unique" ON "jobs" USING btree ("project_id","number","attempt");--> statement-breakpoint
CREATE INDEX "jobs_recovers_job_idx" ON "jobs" USING btree ("recovers_job_id");