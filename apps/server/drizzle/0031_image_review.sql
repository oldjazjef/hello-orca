ALTER TYPE "public"."agent_tool" ADD VALUE 'request_review';--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "review" jsonb;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "review_verdicts" jsonb;