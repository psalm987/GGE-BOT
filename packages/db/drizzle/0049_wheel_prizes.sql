CREATE TABLE "wheel_prizes" (
	"account_id" uuid NOT NULL,
	"wheel" text NOT NULL,
	"day" date NOT NULL,
	"prize" text NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"wins" integer NOT NULL,
	"amount" bigint NOT NULL,
	"tickets" integer NOT NULL,
	"last_at" timestamp with time zone NOT NULL,
	CONSTRAINT "wheel_prizes_account_id_wheel_day_prize_pk" PRIMARY KEY("account_id","wheel","day","prize")
);
--> statement-breakpoint
ALTER TABLE "wheel_prizes" ADD CONSTRAINT "wheel_prizes_account_id_game_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."game_accounts"("id") ON DELETE cascade ON UPDATE no action;