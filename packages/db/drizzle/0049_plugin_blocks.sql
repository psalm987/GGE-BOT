CREATE TABLE "plugin_blocks" (
	"plugin_key" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "plugin_blocks_reason_valid" CHECK (char_length("plugin_blocks"."reason") between 1 and 300)
);
--> statement-breakpoint
ALTER TABLE "plugin_blocks" ADD CONSTRAINT "plugin_blocks_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
-- Turning a plugin off or on again changes what every bot with it should run, so it wakes the runner.
CREATE TRIGGER plugin_blocks_notify_desired AFTER INSERT OR UPDATE OR DELETE ON plugin_blocks
    FOR EACH STATEMENT EXECUTE FUNCTION gge_notify_desired();
