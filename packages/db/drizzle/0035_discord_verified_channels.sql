CREATE TABLE "discord_channel_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"code" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"wrong_tries" integer DEFAULT 0 NOT NULL,
	"posted_at" timestamp with time zone,
	"post_error" text,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "discord_verified_channels" (
	"user_id" uuid NOT NULL,
	"channel_id" text NOT NULL,
	"source" text NOT NULL,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "discord_verified_channels_user_id_channel_id_pk" PRIMARY KEY("user_id","channel_id")
);
--> statement-breakpoint
ALTER TABLE "discord_channel_codes" ADD CONSTRAINT "discord_channel_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "discord_verified_channels" ADD CONSTRAINT "discord_verified_channels_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "discord_channel_codes_user" ON "discord_channel_codes" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "discord_channel_codes_unposted" ON "discord_channel_codes" USING btree ("created_at") WHERE "discord_channel_codes"."posted_at" is null and "discord_channel_codes"."post_error" is null;--> statement-breakpoint
-- Every channel saved before verification began is trusted once, for the player who saved it, so live feeds keep working.
-- Later channels need a code. A value that is not a channel ID is left alone and stays refused.
INSERT INTO "discord_verified_channels" ("user_id", "channel_id", "source")
SELECT DISTINCT "users"."id", "users"."discord_status_channel", 'migration'
FROM "users"
WHERE "users"."discord_status_channel" ~ '^[0-9]{17,20}$'
ON CONFLICT DO NOTHING;
--> statement-breakpoint
INSERT INTO "discord_verified_channels" ("user_id", "channel_id", "source")
SELECT DISTINCT "game_accounts"."owner_id", "plugin_settings"."options"->>"channel_key", 'migration'
FROM "plugin_settings"
INNER JOIN "game_accounts" ON "game_accounts"."id" = "plugin_settings"."account_id"
CROSS JOIN unnest(ARRAY['channelID', 'stormChannelID']) AS "channel_key"
WHERE "plugin_settings"."options"->>"channel_key" ~ '^[0-9]{17,20}$'
ON CONFLICT DO NOTHING;
