ALTER TABLE "project_knowledge_settings" ALTER COLUMN "proactivity" SET DEFAULT 'silent';--> statement-breakpoint
-- "ask" was the default until now, so a saved "ask" is rarely a deliberate choice: knowledge no longer shows up in the chat unasked.
UPDATE "project_knowledge_settings" SET "proactivity" = 'silent' WHERE "proactivity" = 'ask';
