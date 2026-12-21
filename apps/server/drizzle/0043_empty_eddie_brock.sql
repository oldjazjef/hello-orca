ALTER TABLE "jobs" ADD COLUMN "effort" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "cache_write_tokens" bigint;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "context_tokens" bigint;--> statement-breakpoint
ALTER TABLE "project_agents" ADD COLUMN "effort" text;--> statement-breakpoint
ALTER TABLE "team_template_agents" ADD COLUMN "effort" text;