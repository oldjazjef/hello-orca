CREATE TYPE "public"."knowledge_action" AS ENUM('created', 'edited', 'approved', 'rejected', 'merged', 'promoted', 'status_changed');--> statement-breakpoint
CREATE TYPE "public"."knowledge_actor_kind" AS ENUM('user', 'agent', 'system');--> statement-breakpoint
CREATE TYPE "public"."knowledge_confidentiality" AS ENUM('normal', 'project_only', 'no_external');--> statement-breakpoint
CREATE TYPE "public"."knowledge_edge_kind" AS ENUM('justifies', 'implements', 'supersedes', 'contradicts', 'depends_on', 'concerns', 'similar_to');--> statement-breakpoint
CREATE TYPE "public"."knowledge_kind" AS ENUM('requirement', 'decision', 'rule', 'fact', 'content', 'concept');--> statement-breakpoint
CREATE TYPE "public"."knowledge_proactivity" AS ENUM('off', 'silent', 'hints', 'ask', 'auto');--> statement-breakpoint
CREATE TYPE "public"."knowledge_reviewers" AS ENUM('owner_admin', 'members');--> statement-breakpoint
CREATE TYPE "public"."knowledge_scope" AS ENUM('instance', 'workspace', 'project');--> statement-breakpoint
CREATE TYPE "public"."knowledge_share_with" AS ENUM('none', 'all', 'selected');--> statement-breakpoint
CREATE TYPE "public"."knowledge_source_kind" AS ENUM('manual', 'chat_message', 'plan', 'reference', 'repo_file', 'job', 'feedback', 'human_answer');--> statement-breakpoint
CREATE TYPE "public"."knowledge_status" AS ENUM('proposed', 'approved', 'rejected', 'outdated', 'superseded');--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_search';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_get';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_related';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_rules';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_propose';--> statement-breakpoint
-- array_to_string is only STABLE; a generated column needs an IMMUTABLE expression.
CREATE FUNCTION "knowledge_tags_text"(tags text[]) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT array_to_string(tags, ' ') $$;--> statement-breakpoint
CREATE TABLE "knowledge_bases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scope" "knowledge_scope" NOT NULL,
	"workspace_id" uuid,
	"project_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_bases_scope_owner" CHECK (("knowledge_bases"."scope" = 'instance' AND "knowledge_bases"."workspace_id" IS NULL AND "knowledge_bases"."project_id" IS NULL) OR ("knowledge_bases"."scope" = 'workspace' AND "knowledge_bases"."workspace_id" IS NOT NULL AND "knowledge_bases"."project_id" IS NULL) OR ("knowledge_bases"."scope" = 'project' AND "knowledge_bases"."project_id" IS NOT NULL AND "knowledge_bases"."workspace_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "knowledge_edges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_id" uuid NOT NULL,
	"to_id" uuid NOT NULL,
	"kind" "knowledge_edge_kind" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_edges_no_self" CHECK ("knowledge_edges"."from_id" <> "knowledge_edges"."to_id")
);
--> statement-breakpoint
CREATE TABLE "knowledge_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"base_id" uuid NOT NULL,
	"kind" "knowledge_kind" NOT NULL,
	"status" "knowledge_status" DEFAULT 'proposed' NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"confidence" double precision,
	"confidentiality" "knowledge_confidentiality" DEFAULT 'normal' NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"superseded_by" uuid,
	"created_by_kind" "knowledge_actor_kind" NOT NULL,
	"created_by_user_id" uuid,
	"created_by_job_id" uuid,
	"created_by_name" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, coalesce(title, '') || ' ' || coalesce(body, '') || ' ' || knowledge_tags_text(tags))) STORED,
	CONSTRAINT "knowledge_entries_confidence_range" CHECK ("knowledge_entries"."confidence" IS NULL OR ("knowledge_entries"."confidence" >= 0 AND "knowledge_entries"."confidence" <= 1))
);
--> statement-breakpoint
CREATE TABLE "knowledge_history" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_kind" "knowledge_actor_kind" NOT NULL,
	"actor_user_id" uuid,
	"actor_job_id" uuid,
	"actor_name" text DEFAULT '' NOT NULL,
	"action" "knowledge_action" NOT NULL,
	"note" text,
	"snapshot" jsonb
);
--> statement-breakpoint
CREATE TABLE "knowledge_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entry_id" uuid NOT NULL,
	"kind" "knowledge_source_kind" NOT NULL,
	"ref" text NOT NULL,
	"url" text,
	"excerpt" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_knowledge_settings" (
	"project_id" uuid PRIMARY KEY NOT NULL,
	"proactivity" "knowledge_proactivity" DEFAULT 'ask' NOT NULL,
	"trusted_sources" "knowledge_source_kind"[] DEFAULT ARRAY['repo_file','human_answer','chat_message']::knowledge_source_kind[] NOT NULL,
	"reviewers" "knowledge_reviewers" DEFAULT 'owner_admin' NOT NULL,
	"share_with" "knowledge_share_with" DEFAULT 'none' NOT NULL,
	"share_project_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"review_counts_as_waiting" boolean DEFAULT true NOT NULL,
	"last_scan_job_id" uuid,
	"last_scan_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_bases" ADD CONSTRAINT "knowledge_bases_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_edges" ADD CONSTRAINT "knowledge_edges_from_id_knowledge_entries_id_fk" FOREIGN KEY ("from_id") REFERENCES "public"."knowledge_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_edges" ADD CONSTRAINT "knowledge_edges_to_id_knowledge_entries_id_fk" FOREIGN KEY ("to_id") REFERENCES "public"."knowledge_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD CONSTRAINT "knowledge_entries_base_id_knowledge_bases_id_fk" FOREIGN KEY ("base_id") REFERENCES "public"."knowledge_bases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD CONSTRAINT "knowledge_entries_superseded_by_knowledge_entries_id_fk" FOREIGN KEY ("superseded_by") REFERENCES "public"."knowledge_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD CONSTRAINT "knowledge_entries_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD CONSTRAINT "knowledge_entries_created_by_job_id_jobs_id_fk" FOREIGN KEY ("created_by_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_history" ADD CONSTRAINT "knowledge_history_entry_id_knowledge_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."knowledge_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_history" ADD CONSTRAINT "knowledge_history_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_history" ADD CONSTRAINT "knowledge_history_actor_job_id_jobs_id_fk" FOREIGN KEY ("actor_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sources" ADD CONSTRAINT "knowledge_sources_entry_id_knowledge_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."knowledge_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD CONSTRAINT "project_knowledge_settings_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD CONSTRAINT "project_knowledge_settings_last_scan_job_id_jobs_id_fk" FOREIGN KEY ("last_scan_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_bases_instance_unique" ON "knowledge_bases" USING btree ("scope") WHERE "knowledge_bases"."scope" = 'instance';--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_bases_workspace_unique" ON "knowledge_bases" USING btree ("workspace_id") WHERE "knowledge_bases"."scope" = 'workspace';--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_bases_project_unique" ON "knowledge_bases" USING btree ("project_id") WHERE "knowledge_bases"."scope" = 'project';--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_edges_unique" ON "knowledge_edges" USING btree ("from_id","to_id","kind");--> statement-breakpoint
CREATE INDEX "knowledge_edges_to_idx" ON "knowledge_edges" USING btree ("to_id");--> statement-breakpoint
CREATE INDEX "knowledge_entries_base_status_idx" ON "knowledge_entries" USING btree ("base_id","status");--> statement-breakpoint
CREATE INDEX "knowledge_entries_search_idx" ON "knowledge_entries" USING gin ("search");--> statement-breakpoint
CREATE INDEX "knowledge_history_entry_idx" ON "knowledge_history" USING btree ("entry_id","at");--> statement-breakpoint
CREATE INDEX "knowledge_sources_entry_idx" ON "knowledge_sources" USING btree ("entry_id");--> statement-breakpoint
CREATE INDEX "knowledge_sources_kind_ref_idx" ON "knowledge_sources" USING btree ("kind","ref");