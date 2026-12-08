CREATE TABLE "usage_limits" (
	"host_id" uuid NOT NULL,
	"capability" text NOT NULL,
	"resets_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_limits_host_id_capability_pk" PRIMARY KEY("host_id","capability")
);
--> statement-breakpoint
ALTER TABLE "jobs" ADD COLUMN "usage_limit_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "usage_limits" ADD CONSTRAINT "usage_limits_host_id_hosts_id_fk" FOREIGN KEY ("host_id") REFERENCES "public"."hosts"("id") ON DELETE cascade ON UPDATE no action;