CREATE TABLE "problem_hours" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"account_id" uuid NOT NULL,
	"plugin" text NOT NULL,
	"command" text NOT NULL,
	"error" text NOT NULL,
	"count" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "problem_hours" ADD CONSTRAINT "problem_hours_account_id_game_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."game_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "problem_hours_refusal" ON "problem_hours" USING btree ("account_id","plugin","command","error","hour");--> statement-breakpoint
CREATE INDEX "problem_hours_hour" ON "problem_hours" USING btree ("hour");