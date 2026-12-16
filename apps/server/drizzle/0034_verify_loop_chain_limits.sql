ALTER TABLE "jobs" ADD COLUMN "verify_ok" boolean;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "verify_repair_rounds" integer;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "verify_command" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "verify_output" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "chain_root_job_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "chain_extensions" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "chain_held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_chain_root_job_id_jobs_id_fk" FOREIGN KEY ("chain_root_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_chain_root_idx" ON "jobs" USING btree ("chain_root_job_id");