CREATE TYPE "public"."permission_mode" AS ENUM('read_only', 'edit', 'edit_and_run', 'full');--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "permission_mode" "permission_mode" DEFAULT 'edit' NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "allowed_commands" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "project_agents" ADD COLUMN "permission_mode" "permission_mode" DEFAULT 'edit' NOT NULL;--> statement-breakpoint
ALTER TABLE "project_agents" ADD COLUMN "allowed_commands" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "team_template_agents" ADD COLUMN "permission_mode" "permission_mode" DEFAULT 'edit' NOT NULL;--> statement-breakpoint
ALTER TABLE "team_template_agents" ADD COLUMN "allowed_commands" jsonb DEFAULT '[]'::jsonb NOT NULL;