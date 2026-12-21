CREATE TYPE "public"."connector_network_mode" AS ENUM('allowlist', 'open');--> statement-breakpoint
CREATE TYPE "public"."connector_origin" AS ENUM('builtin', 'npm', 'github');--> statement-breakpoint
CREATE TYPE "public"."knowledge_sync_mode" AS ENUM('sync', 'test');--> statement-breakpoint
CREATE TYPE "public"."knowledge_sync_status" AS ENUM('queued', 'running', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."knowledge_sync_trigger" AS ENUM('manual', 'schedule', 'webhook', 'test');--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_documents';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_document_read';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_flag';--> statement-breakpoint
ALTER TYPE "public"."knowledge_action" ADD VALUE 'flagged';--> statement-breakpoint
ALTER TYPE "public"."knowledge_source_kind" ADD VALUE 'document';--> statement-breakpoint
ALTER TYPE "public"."knowledge_source_kind" ADD VALUE 'board';--> statement-breakpoint
CREATE TABLE "knowledge_connectors" (
	"id" text PRIMARY KEY NOT NULL,
	"origin" "connector_origin" NOT NULL,
	"spec" text,
	"version" text NOT NULL,
	"integrity" text,
	"manifest" jsonb NOT NULL,
	"approved_by_user_id" uuid,
	"approved_by_name" text,
	"approved_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_document_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"idx" integer NOT NULL,
	"text" text NOT NULL,
	"search" "tsvector" GENERATED ALWAYS AS (to_tsvector('simple'::regconfig, coalesce(text, ''))) STORED
);
--> statement-breakpoint
CREATE TABLE "knowledge_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"url" text,
	"mime" text DEFAULT 'text/markdown' NOT NULL,
	"source_updated_at" timestamp with time zone,
	"content" text DEFAULT '' NOT NULL,
	"content_hash" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"chars" integer DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_run_id" uuid,
	"deleted_at" timestamp with time zone,
	"extraction_job_id" uuid,
	"extracted_hash" text,
	"extracted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "knowledge_source_configs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"connector_id" text NOT NULL,
	"name" text NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"secrets_encrypted" text DEFAULT '' NOT NULL,
	"secret_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"host_id" uuid,
	"schedule" jsonb,
	"timezone" text DEFAULT 'Europe/Zurich' NOT NULL,
	"next_sync_at" timestamp with time zone,
	"enabled" boolean DEFAULT true NOT NULL,
	"network_mode" "connector_network_mode" DEFAULT 'allowlist' NOT NULL,
	"max_documents_per_sync" integer DEFAULT 200 NOT NULL,
	"max_extraction_jobs_per_day" integer DEFAULT 3 NOT NULL,
	"max_chars_per_day" integer DEFAULT 200000 NOT NULL,
	"counter_day" text DEFAULT '' NOT NULL,
	"extraction_jobs_today" integer DEFAULT 0 NOT NULL,
	"chars_today" integer DEFAULT 0 NOT NULL,
	"syncs_total" integer DEFAULT 0 NOT NULL,
	"extraction_jobs_total" integer DEFAULT 0 NOT NULL,
	"extraction_agent_id" uuid,
	"webhook_token_hash" text,
	"webhook_last_at" timestamp with time zone,
	"cursor" text,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "knowledge_sync_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"trigger" "knowledge_sync_trigger" NOT NULL,
	"mode" "knowledge_sync_mode" DEFAULT 'sync' NOT NULL,
	"status" "knowledge_sync_status" DEFAULT 'queued' NOT NULL,
	"host_id" uuid,
	"requested_by_user_id" uuid,
	"cursor_before" text,
	"cursor_after" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"dispatched_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"seen" integer DEFAULT 0 NOT NULL,
	"created" integer DEFAULT 0 NOT NULL,
	"changed" integer DEFAULT 0 NOT NULL,
	"unchanged" integer DEFAULT 0 NOT NULL,
	"removed" integer DEFAULT 0 NOT NULL,
	"truncated" boolean DEFAULT false NOT NULL,
	"complete" boolean DEFAULT false NOT NULL,
	"error" text,
	"sample_title" text,
	"extraction_job_id" uuid,
	"extraction_skipped" text
);
--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD COLUMN "flagged_reason" text;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD COLUMN "flagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "knowledge_entries" ADD COLUMN "maintenance_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "maintenance_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "maintenance_interval_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "maintenance_user_id" uuid;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "maintenance_last_run_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "maintenance_last_job_id" uuid;--> statement-breakpoint
ALTER TABLE "knowledge_connectors" ADD CONSTRAINT "knowledge_connectors_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document_chunks" ADD CONSTRAINT "knowledge_document_chunks_document_id_knowledge_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."knowledge_documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document_chunks" ADD CONSTRAINT "knowledge_document_chunks_source_id_knowledge_source_configs_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_source_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_document_chunks" ADD CONSTRAINT "knowledge_document_chunks_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_source_id_knowledge_source_configs_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_source_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_documents" ADD CONSTRAINT "knowledge_documents_extraction_job_id_jobs_id_fk" FOREIGN KEY ("extraction_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_source_configs" ADD CONSTRAINT "knowledge_source_configs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_source_configs" ADD CONSTRAINT "knowledge_source_configs_host_id_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."hosts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_source_configs" ADD CONSTRAINT "knowledge_source_configs_extraction_agent_id_project_agents_id_fk" FOREIGN KEY ("extraction_agent_id") REFERENCES "public"."project_agents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_source_configs" ADD CONSTRAINT "knowledge_source_configs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sync_runs" ADD CONSTRAINT "knowledge_sync_runs_source_id_knowledge_source_configs_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."knowledge_source_configs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sync_runs" ADD CONSTRAINT "knowledge_sync_runs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sync_runs" ADD CONSTRAINT "knowledge_sync_runs_host_id_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."hosts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sync_runs" ADD CONSTRAINT "knowledge_sync_runs_requested_by_user_id_users_id_fk" FOREIGN KEY ("requested_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_sync_runs" ADD CONSTRAINT "knowledge_sync_runs_extraction_job_id_jobs_id_fk" FOREIGN KEY ("extraction_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_document_chunks_unique" ON "knowledge_document_chunks" USING btree ("document_id","idx");--> statement-breakpoint
CREATE INDEX "knowledge_document_chunks_search_idx" ON "knowledge_document_chunks" USING gin ("search");--> statement-breakpoint
CREATE INDEX "knowledge_document_chunks_project_idx" ON "knowledge_document_chunks" USING btree ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_documents_source_external_unique" ON "knowledge_documents" USING btree ("source_id","external_id");--> statement-breakpoint
CREATE INDEX "knowledge_documents_project_changed_idx" ON "knowledge_documents" USING btree ("project_id","changed_at");--> statement-breakpoint
CREATE INDEX "knowledge_documents_extraction_job_idx" ON "knowledge_documents" USING btree ("extraction_job_id");--> statement-breakpoint
CREATE INDEX "knowledge_source_configs_project_idx" ON "knowledge_source_configs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "knowledge_source_configs_due_idx" ON "knowledge_source_configs" USING btree ("next_sync_at");--> statement-breakpoint
CREATE INDEX "knowledge_sync_runs_source_idx" ON "knowledge_sync_runs" USING btree ("source_id","created_at");--> statement-breakpoint
CREATE INDEX "knowledge_sync_runs_status_idx" ON "knowledge_sync_runs" USING btree ("status");--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD CONSTRAINT "project_knowledge_settings_maintenance_user_id_users_id_fk" FOREIGN KEY ("maintenance_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD CONSTRAINT "project_knowledge_settings_maintenance_last_job_id_jobs_id_fk" FOREIGN KEY ("maintenance_last_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;