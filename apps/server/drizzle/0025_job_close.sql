ALTER TYPE "public"."agent_tool" ADD VALUE 'close_job' BEFORE 'merge_change_set';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'close_plan' BEFORE 'merge_change_set';--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "close_reason" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "close_reason" text;