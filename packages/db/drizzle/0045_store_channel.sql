CREATE TABLE "store_names" (
	"kind" text NOT NULL,
	"key" text NOT NULL,
	"name_key" text NOT NULL,
	"name" text NOT NULL,
	"names" jsonb NOT NULL,
	CONSTRAINT "store_names_kind_key_pk" PRIMARY KEY("kind","key")
);
--> statement-breakpoint
CREATE TABLE "store_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"request" jsonb NOT NULL,
	"kind" text GENERATED ALWAYS AS (request->>'kind') STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"outcome" jsonb,
	CONSTRAINT "store_requests_closed" CHECK (("store_requests"."closed_at" is null) = ("store_requests"."outcome" is null))
);
--> statement-breakpoint
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_requests" ADD CONSTRAINT "store_requests_account_id_game_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."game_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_requests_one_trade" ON "store_requests" USING btree ("account_id") WHERE "store_requests"."kind" <> 'read' and "store_requests"."outcome" is null;--> statement-breakpoint
CREATE INDEX "store_requests_created" ON "store_requests" USING btree ("created_at");--> statement-breakpoint
CREATE FUNCTION gge_notify_store() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('gge_store', NEW.id::text);
    RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER store_requests_notify AFTER INSERT ON store_requests
    FOR EACH ROW EXECUTE FUNCTION gge_notify_store();
