CREATE TABLE "boards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "board_elements_project_idx";--> statement-breakpoint
DROP INDEX "board_events_project_seq_unique";--> statement-breakpoint
ALTER TABLE "board_elements" ADD COLUMN "board_id" uuid;--> statement-breakpoint
ALTER TABLE "board_events" ADD COLUMN "board_id" uuid;--> statement-breakpoint
-- Every existing project gets its first board; the previous board content moves onto it.
INSERT INTO "boards" ("project_id", "name", "created_at", "updated_at") SELECT "id", 'Board', "created_at", now() FROM "projects";--> statement-breakpoint
UPDATE "board_elements" SET "board_id" = "boards"."id" FROM "boards" WHERE "boards"."project_id" = "board_elements"."project_id";--> statement-breakpoint
UPDATE "board_events" SET "board_id" = "boards"."id" FROM "boards" WHERE "boards"."project_id" = "board_events"."project_id";--> statement-breakpoint
ALTER TABLE "board_elements" ALTER COLUMN "board_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "board_events" ALTER COLUMN "board_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "boards" ADD CONSTRAINT "boards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "boards_project_idx" ON "boards" USING btree ("project_id","created_at");--> statement-breakpoint
ALTER TABLE "board_elements" ADD CONSTRAINT "board_elements_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "board_events" ADD CONSTRAINT "board_events_board_id_boards_id_fk" FOREIGN KEY ("board_id") REFERENCES "public"."boards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "board_elements_board_idx" ON "board_elements" USING btree ("board_id","z");--> statement-breakpoint
CREATE UNIQUE INDEX "board_events_board_seq_unique" ON "board_events" USING btree ("board_id","seq");