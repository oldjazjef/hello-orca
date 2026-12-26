ALTER TYPE "public"."agent_tool" ADD VALUE 'report_blocked' BEFORE 'knowledge_search';--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "blocked_reason" text;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "start_after" jsonb DEFAULT '[]'::jsonb NOT NULL;