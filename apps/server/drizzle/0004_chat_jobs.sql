CREATE TYPE "public"."chat_message_kind" AS ENUM('human', 'agent', 'job_status', 'system');--> statement-breakpoint
CREATE TYPE "public"."job_status" AS ENUM('queued', 'assigned', 'running', 'waiting_for_input', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'team_template.created';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'team_template.updated';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'team_template.deleted';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'job.cancelled';--> statement-breakpoint
CREATE TABLE "chat_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigint GENERATED ALWAYS AS IDENTITY (sequence name "chat_messages_seq_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"project_id" uuid NOT NULL,
	"thread_id" uuid,
	"kind" "chat_message_kind" NOT NULL,
	"author_user_id" uuid,
	"author_agent_id" uuid,
	"body" text NOT NULL,
	"mentions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"agent_id" uuid,
	"team_id" uuid,
	"agent_handle" text NOT NULL,
	"agent_name" text NOT NULL,
	"team_name" text NOT NULL,
	"capability" text NOT NULL,
	"team_prompt" text DEFAULT '' NOT NULL,
	"agent_prompt" text DEFAULT '' NOT NULL,
	"instruction" text NOT NULL,
	"repository_aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_user_id" uuid,
	"priority" integer DEFAULT 0 NOT NULL,
	"status" "job_status" DEFAULT 'queued' NOT NULL,
	"runner_id" uuid,
	"queue_reason" text,
	"error" text,
	"thread_root_message_id" uuid NOT NULL,
	"branch" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "project_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"name" text NOT NULL,
	"handle" text NOT NULL,
	"role_prompt" text DEFAULT '' NOT NULL,
	"capability" text NOT NULL,
	"repository_aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "project_agents_handle_format" CHECK ("project_agents"."handle" ~ '^[a-z0-9][a-z0-9-]{0,31}$')
);
--> statement-breakpoint
CREATE TABLE "project_teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"template_id" uuid,
	"name" text NOT NULL,
	"handle" text NOT NULL,
	"task" text DEFAULT '' NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"working_mode" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_teams_handle_format" CHECK ("project_teams"."handle" ~ '^[a-z0-9][a-z0-9-]{0,31}$')
);
--> statement-breakpoint
CREATE TABLE "team_template_agents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"name" text NOT NULL,
	"handle" text NOT NULL,
	"role_prompt" text DEFAULT '' NOT NULL,
	"capability" text NOT NULL,
	"repository_aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "team_template_agents_handle_format" CHECK ("team_template_agents"."handle" ~ '^[a-z0-9][a-z0-9-]{0,31}$')
);
--> statement-breakpoint
CREATE TABLE "team_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"handle" text NOT NULL,
	"task" text DEFAULT '' NOT NULL,
	"goal" text DEFAULT '' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"working_mode" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "team_templates_handle_format" CHECK ("team_templates"."handle" ~ '^[a-z0-9][a-z0-9-]{0,31}$')
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "job_counter" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "handle" text;--> statement-breakpoint
UPDATE "users" SET "handle" = left(coalesce(nullif(regexp_replace(regexp_replace(lower("display_name"), '[^a-z0-9]+', '-', 'g'), '^-+|-+$', '', 'g'), ''), 'user'), 23) || '-' || substr(md5("id"::text), 1, 8) WHERE "handle" IS NULL;--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "handle" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_thread_id_chat_messages_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_author_user_id_users_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_author_agent_id_project_agents_id_fk" FOREIGN KEY ("author_agent_id") REFERENCES "public"."project_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_agent_id_project_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "public"."project_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_team_id_project_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."project_teams"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_runner_id_runners_id_fk" FOREIGN KEY ("runner_id") REFERENCES "public"."runners"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_thread_root_message_id_chat_messages_id_fk" FOREIGN KEY ("thread_root_message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_agents" ADD CONSTRAINT "project_agents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_agents" ADD CONSTRAINT "project_agents_team_id_project_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."project_teams"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_teams" ADD CONSTRAINT "project_teams_template_id_team_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."team_templates"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_template_agents" ADD CONSTRAINT "team_template_agents_template_id_team_templates_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."team_templates"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_templates" ADD CONSTRAINT "team_templates_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "chat_messages_seq_unique" ON "chat_messages" USING btree ("seq");--> statement-breakpoint
CREATE INDEX "chat_messages_project_thread_seq_idx" ON "chat_messages" USING btree ("project_id","thread_id","seq");--> statement-breakpoint
CREATE INDEX "chat_messages_thread_id_idx" ON "chat_messages" USING btree ("thread_id");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_project_number_unique" ON "jobs" USING btree ("project_id","number");--> statement-breakpoint
CREATE UNIQUE INDEX "jobs_thread_root_unique" ON "jobs" USING btree ("thread_root_message_id");--> statement-breakpoint
CREATE INDEX "jobs_project_status_idx" ON "jobs" USING btree ("project_id","status");--> statement-breakpoint
CREATE INDEX "jobs_runner_id_idx" ON "jobs" USING btree ("runner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_agents_project_handle_unique" ON "project_agents" USING btree ("project_id","handle");--> statement-breakpoint
CREATE INDEX "project_agents_team_id_idx" ON "project_agents" USING btree ("team_id");--> statement-breakpoint
CREATE UNIQUE INDEX "project_teams_project_handle_unique" ON "project_teams" USING btree ("project_id","handle");--> statement-breakpoint
CREATE UNIQUE INDEX "team_template_agents_template_handle_unique" ON "team_template_agents" USING btree ("template_id","handle");--> statement-breakpoint
CREATE INDEX "team_templates_workspace_id_idx" ON "team_templates" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "team_templates_workspace_handle_unique" ON "team_templates" USING btree ("workspace_id","handle");--> statement-breakpoint
CREATE UNIQUE INDEX "users_handle_unique" ON "users" USING btree ("handle");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_handle_format" CHECK ("users"."handle" ~ '^[a-z0-9][a-z0-9-]{0,31}$');