CREATE TABLE "discord_event_alerts_sent" (
	"user_id" uuid NOT NULL,
	"server_id" integer NOT NULL,
	"event_id" integer NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discord_event_alerts_sent_user_id_server_id_event_id_pk" PRIMARY KEY("user_id","server_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "discord_event_alerts" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "discord_event_alerts_sent" ADD CONSTRAINT "discord_event_alerts_sent_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_event_alerts_sent" ADD CONSTRAINT "discord_event_alerts_sent_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;