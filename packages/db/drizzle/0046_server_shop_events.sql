CREATE TABLE "server_shop_events" (
	"server_id" integer NOT NULL,
	"event_id" integer NOT NULL,
	"entry" jsonb NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "server_shop_events_server_id_event_id_pk" PRIMARY KEY("server_id","event_id")
);
--> statement-breakpoint
ALTER TABLE "server_shop_events" ADD CONSTRAINT "server_shop_events_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE cascade ON UPDATE no action;