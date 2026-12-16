ALTER TABLE "agent_questions" ADD COLUMN "options" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "recommended" integer;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "main_message_id" uuid;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "answer_choice" integer;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "answer_text" text;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD COLUMN "answered_by_name" text;--> statement-breakpoint
ALTER TABLE "agent_questions" ADD CONSTRAINT "agent_questions_main_message_id_chat_messages_id_fk" FOREIGN KEY ("main_message_id") REFERENCES "public"."chat_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "agent_questions_main_message_unique" ON "agent_questions" USING btree ("main_message_id");