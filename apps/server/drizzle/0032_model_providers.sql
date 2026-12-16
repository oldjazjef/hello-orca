CREATE TYPE "public"."model_provider_kind" AS ENUM('anthropic', 'anthropic_compatible', 'openai', 'openai_compatible');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'model_provider.created' BEFORE 'job.cancelled';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'model_provider.updated' BEFORE 'job.cancelled';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'model_provider.deleted' BEFORE 'job.cancelled';--> statement-breakpoint
CREATE TABLE "model_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" "model_provider_kind" NOT NULL,
	"base_url" text,
	"api_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "provider_id" uuid;--> statement-breakpoint
ALTER TABLE "project_agents" ADD COLUMN "provider_id" uuid;--> statement-breakpoint
ALTER TABLE "team_template_agents" ADD COLUMN "provider_id" uuid;--> statement-breakpoint
ALTER TABLE "model_providers" ADD CONSTRAINT "model_providers_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "model_providers_workspace_id_idx" ON "model_providers" USING btree ("workspace_id");--> statement-breakpoint
CREATE UNIQUE INDEX "model_providers_workspace_name_unique" ON "model_providers" USING btree ("workspace_id","name");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_provider_id_model_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."model_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_agents" ADD CONSTRAINT "project_agents_provider_id_model_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."model_providers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "team_template_agents" ADD CONSTRAINT "team_template_agents_provider_id_model_providers_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."model_providers"("id") ON DELETE set null ON UPDATE no action;