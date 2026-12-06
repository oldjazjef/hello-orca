CREATE TYPE "public"."plan_status" AS ENUM('proposed', 'approved', 'rejected', 'executing', 'done', 'failed');--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'request_job';--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'propose_plan';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'job.retargeted';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'plan.approved';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'plan.rejected';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'plan.edited';--> statement-breakpoint
ALTER TYPE "public"."audit_action" ADD VALUE 'coordinator.settings_changed';--> statement-breakpoint
CREATE TABLE "job_dependencies" (
	"job_id" uuid NOT NULL,
	"depends_on_job_id" uuid NOT NULL,
	CONSTRAINT "job_dependencies_pk" PRIMARY KEY("job_id","depends_on_job_id"),
	CONSTRAINT "job_dependencies_not_self" CHECK ("job_dependencies"."job_id" <> "job_dependencies"."depends_on_job_id")
);
--> statement-breakpoint
CREATE TABLE "plan_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"plan_id" uuid NOT NULL,
	"key" text NOT NULL,
	"target" text NOT NULL,
	"instruction" text NOT NULL,
	"repository_aliases" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"depends_on" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"job_id" uuid
);
--> statement-breakpoint
CREATE TABLE "plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"coordinator_job_id" uuid NOT NULL,
	"message_id" uuid,
	"status" "plan_status" DEFAULT 'proposed' NOT NULL,
	"summary" text NOT NULL,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "coordinator" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "requested_by_job_id" uuid;--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "request_depth" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_agents" ADD COLUMN "coordinator" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "plan_approval_required" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "job_dependencies" ADD CONSTRAINT "job_dependencies_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "job_dependencies" ADD CONSTRAINT "job_dependencies_depends_on_job_id_jobs_id_fk" FOREIGN KEY ("depends_on_job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD CONSTRAINT "plan_tasks_plan_id_plans_id_fk" FOREIGN KEY ("plan_id") REFERENCES "public"."plans"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plan_tasks" ADD CONSTRAINT "plan_tasks_job_id_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_coordinator_job_id_jobs_id_fk" FOREIGN KEY ("coordinator_job_id") REFERENCES "public"."jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "job_dependencies_depends_on_idx" ON "job_dependencies" USING btree ("depends_on_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plan_tasks_plan_key_unique" ON "plan_tasks" USING btree ("plan_id","key");--> statement-breakpoint
CREATE INDEX "plan_tasks_job_idx" ON "plan_tasks" USING btree ("job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_coordinator_job_unique" ON "plans" USING btree ("coordinator_job_id");--> statement-breakpoint
CREATE UNIQUE INDEX "plans_message_unique" ON "plans" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "plans_project_status_idx" ON "plans" USING btree ("project_id","status");--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_requested_by_job_id_jobs_id_fk" FOREIGN KEY ("requested_by_job_id") REFERENCES "public"."jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "project_agents_project_coordinator_unique" ON "project_agents" USING btree ("project_id") WHERE "project_agents"."coordinator";--> statement-breakpoint
-- Datenschritt: jedes bestehende Projekt bekommt Team und Koordinator-Agent (FR-KOOR-01). Ist das Handle
-- `koordinator` im Projekt schon vergeben, bekommt der Koordinator ein Ersatzhandle mit einem Kürzel der Projekt-ID.
WITH targets AS (
  SELECT p."id" AS project_id,
    CASE
      WHEN EXISTS (SELECT 1 FROM "project_teams" t WHERE t."project_id" = p."id" AND t."handle" = 'koordinator')
        OR EXISTS (SELECT 1 FROM "project_agents" a WHERE a."project_id" = p."id" AND a."handle" = 'koordinator')
      THEN 'koordinator-' || substr(md5(p."id"::text), 1, 6)
      ELSE 'koordinator'
    END AS handle
  FROM "projects" p
  WHERE NOT EXISTS (SELECT 1 FROM "project_agents" a WHERE a."project_id" = p."id" AND a."coordinator")
),
new_teams AS (
  INSERT INTO "project_teams" ("id", "project_id", "name", "handle", "task", "goal", "description", "working_mode", "created_at")
  SELECT gen_random_uuid(), t.project_id, 'Koordination', t.handle, '', '', 'Zerlegt Aufträge in Teilaufgaben und schlägt einen Plan vor.', '', now()
  FROM targets t
  RETURNING "id", "project_id", "handle"
)
INSERT INTO "project_agents" ("id", "project_id", "team_id", "name", "handle", "role_prompt", "capability", "repository_aliases", "permission_mode", "allowed_commands", "position", "coordinator")
SELECT gen_random_uuid(), n."project_id", n."id", 'Koordinator', n."handle",
  'Du bist der Koordinator dieses Projekts. Du nimmst Aufträge aus dem Chat entgegen, zerlegst sie in Teilaufgaben und verteilst sie an die passenden Teams. Du änderst keine Dateien und committest nichts. Antworte immer mit dem Werkzeug propose_plan: eine kurze Zusammenfassung und die Teilaufgaben mit Ziel-Handle, Auftrag, Repositories und Abhängigkeiten.',
  'claude', '[]'::jsonb, 'read_only', '[]'::jsonb, 0, true
FROM new_teams n;
