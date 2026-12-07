CREATE TYPE "public"."checks_state" AS ENUM('none', 'pending', 'passing', 'failing');--> statement-breakpoint
ALTER TABLE "change_sets" ADD COLUMN "auto_merge_notice" text;--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "checks" "checks_state";--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "auto_merge" boolean DEFAULT false NOT NULL;