CREATE TABLE "login_holds" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"next_login_at" timestamp with time zone NOT NULL,
	"set_by" text NOT NULL,
	CONSTRAINT "login_holds_set_by" CHECK ("login_holds"."set_by" in ('gap', 'game'))
);
--> statement-breakpoint
ALTER TABLE "login_holds" ADD CONSTRAINT "login_holds_account_id_game_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."game_accounts"("id") ON DELETE cascade ON UPDATE no action;