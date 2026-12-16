ALTER TYPE "public"."agent_tool" ADD VALUE 'save_schedule';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'delete_schedule';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'schedule.changed';--> statement-breakpoint
CREATE TABLE "project_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"instruction" text NOT NULL,
	"target" text NOT NULL,
	"trigger" jsonb NOT NULL,
	"timezone" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"overlap" text DEFAULT 'skip' NOT NULL,
	"catch_up" text DEFAULT 'once' NOT NULL,
	"pause_after_failures" integer DEFAULT 3 NOT NULL,
	"paused_reason" text,
	"failures_since" timestamp with time zone DEFAULT now() NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"last_skip_reason" text,
	"created_by_user_id" uuid,
	"created_by_coordinator" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "schedule_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "coordinator_schedules" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD CONSTRAINT "project_schedules_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD CONSTRAINT "project_schedules_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "project_schedules_project_idx" ON "project_schedules" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "project_schedules_due_idx" ON "project_schedules" USING btree ("enabled","next_run_at");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_schedule_id_project_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."project_schedules"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "jobs_schedule_idx" ON "jobs" USING btree ("schedule_id","created_at");--> statement-breakpoint
-- Move the entries of the former harness plugin "Scheduled jobs" into schedules of their own. next_run_at stays empty:
-- the scheduler computes the next time without starting a run immediately.
INSERT INTO "project_schedules" ("project_id", "title", "instruction", "target", "trigger", "timezone", "enabled", "updated_at")
SELECT
	p."project_id",
	e->>'title',
	e->>'instruction',
	e->>'target',
	jsonb_build_object('kind', 'cron', 'expression',
		CASE e->'repeat'->>'every'
			WHEN 'hour' THEN (e->'repeat'->>'minute') || ' * * * *'
			WHEN 'day' THEN (e->'repeat'->>'minute') || ' ' || (e->'repeat'->>'hour') || ' * * *'
			ELSE (e->'repeat'->>'minute') || ' ' || (e->'repeat'->>'hour') || ' * * ' || (e->'repeat'->>'weekday')
		END),
	coalesce(e->>'timezone', 'Europe/Zurich'),
	p."enabled" AND coalesce((e->>'enabled')::boolean, true),
	now()
FROM "project_harness_plugins" p, jsonb_array_elements(coalesce(p."config"->'entries', '[]'::jsonb)) e
WHERE p."plugin_id" = 'schedule'
	AND e->>'title' IS NOT NULL AND e->>'instruction' IS NOT NULL AND e->>'target' IS NOT NULL AND e->'repeat'->>'every' IS NOT NULL;--> statement-breakpoint
DELETE FROM "project_harness_plugins" WHERE "plugin_id" = 'schedule';--> statement-breakpoint
DROP TABLE "harness_schedule_state" CASCADE;