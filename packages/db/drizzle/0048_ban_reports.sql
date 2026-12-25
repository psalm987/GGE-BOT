CREATE TABLE "ban_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"account_id" uuid NOT NULL,
	"run_id" bigint,
	"detected_at" timestamp with time zone NOT NULL,
	"banned_until" timestamp with time zone,
	"last_played_at" timestamp with time zone,
	"snapshot" jsonb NOT NULL,
	"note" text,
	CONSTRAINT "ban_reports_run_id_unique" UNIQUE("run_id")
);
--> statement-breakpoint
ALTER TABLE "bot_runs" ADD COLUMN "logged_in_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ban_reports" ADD CONSTRAINT "ban_reports_account_id_game_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."game_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ban_reports_account" ON "ban_reports" USING btree ("account_id","detected_at");--> statement-breakpoint
CREATE INDEX "ban_reports_detected" ON "ban_reports" USING btree ("detected_at");