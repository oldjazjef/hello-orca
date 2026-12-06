CREATE TYPE "public"."change_set_status" AS ENUM('open', 'approved', 'merging', 'merged', 'partially_merged', 'conflict', 'failed', 'closed');--> statement-breakpoint
CREATE TYPE "public"."merge_method" AS ENUM('merge', 'squash', 'rebase');--> statement-breakpoint
CREATE TYPE "public"."pull_request_state" AS ENUM('open', 'merged', 'closed', 'conflict', 'unknown');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'change_set.approved';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'change_set.merged';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'change_set.merge_failed';--> statement-breakpoint
CREATE TABLE "change_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"status" "change_set_status" DEFAULT 'open' NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"merged_at" timestamp with time zone,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "pr_number" integer;--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "pr_state" "pull_request_state";--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "mergeable" boolean;--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "merge_commit_sha" text;--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "merge_error" text;--> statement-breakpoint
ALTER TABLE "job_repositories" ADD COLUMN "merge_order" integer;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "existing_branch" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "merge_order" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "merge_method" "merge_method" DEFAULT 'squash' NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "members_may_merge" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "change_sets" ADD CONSTRAINT "change_sets_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "change_sets" ADD CONSTRAINT "change_sets_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "change_sets_job_unique" ON "change_sets" USING btree ("job_id");