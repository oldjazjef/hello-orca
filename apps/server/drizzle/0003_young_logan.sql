CREATE TYPE "public"."host_status" AS ENUM('online', 'offline', 'paused');--> statement-breakpoint
CREATE TYPE "public"."runner_policy" AS ENUM('own_only', 'approval', 'everyone');--> statement-breakpoint
CREATE TYPE "public"."runner_state" AS ENUM('starting', 'running', 'stopped', 'failed');--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'host.enrolled';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'host.revoked';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'runner.policy_changed';--> statement-breakpoint
CREATE TABLE "host_registration_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone DEFAULT now() + interval '1 hour' NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hosts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"status" "host_status" DEFAULT 'offline' NOT NULL,
	"capabilities" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"resources" jsonb,
	"version" text,
	"max_runners" integer DEFAULT 2 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "hosts_max_runners_positive" CHECK ("hosts"."max_runners" >= 1)
);
--> statement-breakpoint
CREATE TABLE "runners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"host_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"policy" "runner_policy" DEFAULT 'own_only' NOT NULL,
	"state" "runner_state" DEFAULT 'starting' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"stopped_at" timestamp with time zone,
	"last_heartbeat_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "host_registration_tokens" ADD CONSTRAINT "host_registration_tokens_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_registration_tokens" ADD CONSTRAINT "host_registration_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hosts" ADD CONSTRAINT "hosts_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_host_id_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "host_registration_tokens_token_hash_unique" ON "host_registration_tokens" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "hosts_token_hash_unique" ON "hosts" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "hosts_workspace_id_idx" ON "hosts" USING btree ("workspace_id");--> statement-breakpoint
CREATE INDEX "hosts_owner_user_id_idx" ON "hosts" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "runners_project_id_idx" ON "runners" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "runners_host_id_idx" ON "runners" USING btree ("host_id");