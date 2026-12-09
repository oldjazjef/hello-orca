ALTER TYPE "public"."agent_tool" ADD VALUE 'memory_write';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'harness.changed';--> statement-breakpoint
CREATE TABLE "harness_schedule_state" (
	"project_id" uuid NOT NULL,
	"entry_id" text NOT NULL,
	"last_slot" text NOT NULL,
	"last_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "harness_schedule_state_pk" PRIMARY KEY("project_id","entry_id")
);
--> statement-breakpoint
CREATE TABLE "project_harness_plugins" (
	"project_id" uuid NOT NULL,
	"plugin_id" text NOT NULL,
	"enabled" boolean NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by_user_id" uuid,
	CONSTRAINT "project_harness_plugins_pk" PRIMARY KEY("project_id","plugin_id")
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "session_id" text;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "continues_job_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "cost_usd" double precision;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "input_tokens" bigint;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "output_tokens" bigint;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "cache_tokens" bigint;--> statement-breakpoint
ALTER TABLE "harness_schedule_state" ADD CONSTRAINT "harness_schedule_state_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_harness_plugins" ADD CONSTRAINT "project_harness_plugins_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_harness_plugins" ADD CONSTRAINT "project_harness_plugins_updated_by_user_id_users_id_fk" FOREIGN KEY ("updated_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_continues_job_id_jobs_id_fk" FOREIGN KEY ("continues_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;