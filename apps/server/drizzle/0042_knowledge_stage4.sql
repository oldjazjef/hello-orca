CREATE TYPE "public"."access_token_scope" AS ENUM('read', 'propose');--> statement-breakpoint
CREATE TABLE "knowledge_embedding_settings" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"provider_id" uuid,
	"model" text DEFAULT '' NOT NULL,
	"base_url" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "knowledge_embedding_settings_single" CHECK ("knowledge_embedding_settings"."id")
);
--> statement-breakpoint
CREATE TABLE "knowledge_health_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"day" text NOT NULL,
	"score" integer,
	"counts" jsonb NOT NULL
);
--> statement-breakpoint
CREATE TABLE "personal_access_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"hint" text NOT NULL,
	"scope" "access_token_scope" DEFAULT 'read' NOT NULL,
	"all_projects" boolean DEFAULT false NOT NULL,
	"project_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "knowledge_embedding_settings" ADD CONSTRAINT "knowledge_embedding_settings_provider_id_model_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."model_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_health_snapshots" ADD CONSTRAINT "knowledge_health_snapshots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_health_snapshots" ADD CONSTRAINT "knowledge_health_snapshots_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_access_tokens" ADD CONSTRAINT "personal_access_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_health_project_day_unique" ON "knowledge_health_snapshots" USING btree ("project_id","day") WHERE "knowledge_health_snapshots"."project_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_health_workspace_day_unique" ON "knowledge_health_snapshots" USING btree ("workspace_id","day") WHERE "knowledge_health_snapshots"."project_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "personal_access_tokens_hash_unique" ON "personal_access_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "personal_access_tokens_user_idx" ON "personal_access_tokens" USING btree ("user_id");