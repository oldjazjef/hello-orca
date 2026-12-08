CREATE TYPE "public"."login_flow_state" AS ENUM('starting', 'waiting', 'verifying', 'succeeded', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."login_provider" AS ENUM('claude', 'codex', 'github');--> statement-breakpoint
CREATE TABLE "host_login_flows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"host_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" "login_provider" NOT NULL,
	"state" "login_flow_state" DEFAULT 'starting' NOT NULL,
	"url" text,
	"user_code" text,
	"needs_code" boolean DEFAULT false NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "hosts" ADD COLUMN "agent_logins" jsonb;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "waiting_for_login" jsonb;--> statement-breakpoint
ALTER TABLE "host_login_flows" ADD CONSTRAINT "host_login_flows_host_id_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."hosts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "host_login_flows" ADD CONSTRAINT "host_login_flows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "host_login_flows_host_id_idx" ON "host_login_flows" USING btree ("host_id");