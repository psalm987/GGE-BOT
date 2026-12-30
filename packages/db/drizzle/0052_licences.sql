CREATE TABLE "game_sign_ins" (
	"user_id" uuid NOT NULL,
	"account_hash" text NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "game_sign_ins_user_id_account_hash_pk" PRIMARY KEY("user_id","account_hash")
);
--> statement-breakpoint
CREATE TABLE "licences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"holder_id" uuid,
	"source" text NOT NULL,
	"purchase_id" uuid,
	"days" integer NOT NULL,
	"code" text,
	"code_used_at" timestamp with time zone,
	"used_by" uuid,
	"used_at" timestamp with time zone,
	"account_hash" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"granted_by" uuid,
	"note" text,
	"reminded_7_at" timestamp with time zone,
	"reminded_1_at" timestamp with time zone,
	"ended_notice_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "licences_code_unique" UNIQUE("code"),
	CONSTRAINT "licences_source_valid" CHECK ("licences"."source" in ('purchase', 'points', 'trial', 'admin')),
	CONSTRAINT "licences_days_valid" CHECK ("licences"."days" >= 1),
	CONSTRAINT "licences_times_valid" CHECK (("licences"."starts_at" is null) = ("licences"."ends_at" is null) and ("licences"."ends_at" is null or "licences"."ends_at" > "licences"."starts_at")),
	CONSTRAINT "licences_started_is_used" CHECK ("licences"."starts_at" is null or "licences"."used_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "purchases" ALTER COLUMN "package_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "licence_price_minor" integer;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "licence_currency" text;--> statement-breakpoint
ALTER TABLE "app_settings" ADD COLUMN "licence_points" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "points_ledger" ADD COLUMN "licence_id" uuid;--> statement-breakpoint
ALTER TABLE "game_sign_ins" ADD CONSTRAINT "game_sign_ins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_holder_id_users_id_fk" FOREIGN KEY ("holder_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_purchase_id_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."purchases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_used_by_users_id_fk" FOREIGN KEY ("used_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "licences_one_trial" ON "licences" USING btree ("holder_id") WHERE "licences"."source" = 'trial';--> statement-breakpoint
CREATE UNIQUE INDEX "licences_one_waiting" ON "licences" USING btree ("used_by","account_hash") WHERE "licences"."used_at" is not null and "licences"."starts_at" is null and "licences"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "licences_holder" ON "licences" USING btree ("holder_id");--> statement-breakpoint
CREATE INDEX "licences_cover" ON "licences" USING btree ("used_by","account_hash","ends_at");--> statement-breakpoint
CREATE INDEX "licences_purchase" ON "licences" USING btree ("purchase_id");--> statement-breakpoint
ALTER TABLE "points_ledger" ADD CONSTRAINT "points_ledger_licence_id_licences_id_fk" FOREIGN KEY ("licence_id") REFERENCES "public"."licences"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_licence_price_valid" CHECK ("app_settings"."licence_price_minor" >= 0);--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_licence_currency_valid" CHECK ("app_settings"."licence_currency" in ('GHS', 'KES', 'NGN', 'ZAR', 'USD'));--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_licence_price_has_currency" CHECK (("app_settings"."licence_price_minor" is null) = ("app_settings"."licence_currency" is null));--> statement-breakpoint
ALTER TABLE "app_settings" ADD CONSTRAINT "app_settings_licence_points_valid" CHECK ("app_settings"."licence_points" >= 0);--> statement-breakpoint
CREATE TRIGGER licences_notify_desired AFTER INSERT OR UPDATE OR DELETE ON licences
    FOR EACH STATEMENT EXECUTE FUNCTION gge_notify_desired();
--> statement-breakpoint
-- Before the row goes: the foreign key clears used_by, and after that nothing finds these licences.
CREATE FUNCTION gge_forget_licences() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    UPDATE licences SET revoked_at = now() WHERE used_by = OLD.id AND starts_at IS NULL AND revoked_at IS NULL;
    UPDATE licences SET account_hash = NULL WHERE used_by = OLD.id;
    RETURN OLD;
END $$;
--> statement-breakpoint
CREATE TRIGGER users_forget_licences BEFORE DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION gge_forget_licences();
--> statement-breakpoint
-- convert: time left on the old plans becomes one unused licence per player, in whole days.
INSERT INTO licences (holder_id, source, days, note)
SELECT user_id, 'admin', ceil(sum(extract(epoch FROM ends_at - greatest(starts_at, now()))) / 86400)::int, 'Time left on the old plan'
FROM plan_periods WHERE ends_at > now() GROUP BY user_id;
--> statement-breakpoint
-- Trials end here, so nobody gets a second one.
INSERT INTO licences (holder_id, source, days, used_by, used_at, starts_at, ends_at, ended_notice_at)
SELECT user_id, 'trial', greatest(1, round(extract(epoch FROM ends_at - starts_at) / 86400))::int, user_id, created_at,
    least(starts_at, now() - interval '1 second'), least(ends_at, now()), now()
FROM plan_periods WHERE source = 'trial';
--> statement-breakpoint
-- A redeemed code's time is in plan_periods, so its licence is cancelled.
INSERT INTO licences (holder_id, source, purchase_id, days, code, code_used_at, revoked_at, created_at)
SELECT p.buyer_id, 'purchase', c.purchase_id, c.days, c.code, c.redeemed_at, coalesce(c.revoked_at, c.redeemed_at), c.created_at
FROM license_codes c JOIN purchases p ON p.id = c.purchase_id;
--> statement-breakpoint
-- The hash is gameLoginHash in packages/db/src/licences.ts.
INSERT INTO game_sign_ins (user_id, account_hash, first_at)
SELECT a.owner_id, encode(sha256(convert_to(a.server_id || ':' || lower(a.name), 'UTF8')), 'hex'), min(r.logged_in_at)
FROM bot_runs r JOIN game_accounts a ON a.id = r.account_id WHERE r.logged_in_at IS NOT NULL
GROUP BY 1, 2;
