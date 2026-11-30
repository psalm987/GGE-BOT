CREATE TABLE "login_holds" (
	"server_id" integer NOT NULL,
	"account_name" text NOT NULL,
	"next_login_at" timestamp with time zone NOT NULL,
	"set_by" text NOT NULL,
	CONSTRAINT "login_holds_server_id_account_name_pk" PRIMARY KEY("server_id","account_name"),
	CONSTRAINT "login_holds_set_by" CHECK ("login_holds"."set_by" in ('gap', 'game'))
);
--> statement-breakpoint
ALTER TABLE "login_holds" ADD CONSTRAINT "login_holds_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;