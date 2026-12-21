CREATE TYPE "public"."knowledge_hint_mode" AS ENUM('hints', 'ask', 'auto');--> statement-breakpoint
CREATE TYPE "public"."knowledge_hint_stage" AS ENUM('request', 'plan', 'job');--> statement-breakpoint
CREATE TYPE "public"."knowledge_hint_status" AS ENUM('pending', 'applied', 'declined', 'never', 'info');--> statement-breakpoint
ALTER TYPE "public"."agent_tool" ADD VALUE 'knowledge_link';--> statement-breakpoint
ALTER TYPE "public"."knowledge_source_kind" ADD VALUE 'pull_request';--> statement-breakpoint
ALTER TYPE "public"."knowledge_source_kind" ADD VALUE 'test';--> statement-breakpoint
CREATE TABLE "knowledge_hints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"thread_id" uuid,
	"mode" "knowledge_hint_mode" NOT NULL,
	"stage" "knowledge_hint_stage" NOT NULL,
	"status" "knowledge_hint_status" NOT NULL,
	"entries" jsonb NOT NULL,
	"applied_entry_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"answered_by_name" text,
	"answered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "max_hints" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "project_knowledge_settings" ADD COLUMN "suppressed_entry_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "knowledge_hints" ADD CONSTRAINT "knowledge_hints_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_hints" ADD CONSTRAINT "knowledge_hints_message_id_chat_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "knowledge_hints" ADD CONSTRAINT "knowledge_hints_thread_id_chat_messages_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."chat_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "knowledge_hints_message_unique" ON "knowledge_hints" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "knowledge_hints_thread_idx" ON "knowledge_hints" USING btree ("thread_id");