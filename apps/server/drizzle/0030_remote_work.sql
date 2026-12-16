CREATE TYPE "public"."session_client" AS ENUM('web', 'app');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'project.remote_work_changed';--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "remote_work_allowed" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "sessions" ADD COLUMN "client" "session_client" DEFAULT 'web' NOT NULL;