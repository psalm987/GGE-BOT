DO $$
DECLARE
	clash record;
	suffix text;
	candidate text;
	n integer;
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM information_schema.columns
		WHERE table_schema = 'public' AND table_name = 'virtual_presets' AND column_name = 'account_id'
	) THEN
		RETURN;
	END IF;

	ALTER TABLE "virtual_presets" ADD COLUMN "owner_id" uuid;
	UPDATE "virtual_presets" p SET "owner_id" = a."owner_id" FROM "game_accounts" a WHERE a."id" = p."account_id";

	-- Names were unique per account and are now unique per player: the oldest keeps its name, a later one takes its account's.
	FOR clash IN
		SELECT p."id", p."owner_id", p."name", a."name" AS account
		FROM "virtual_presets" p JOIN "game_accounts" a ON a."id" = p."account_id"
		WHERE EXISTS (
			SELECT 1 FROM "virtual_presets" o
			WHERE o."owner_id" = p."owner_id" AND lower(o."name") = lower(p."name") AND (o."created_at", o."id") < (p."created_at", p."id")
		)
		ORDER BY p."created_at", p."id"
	LOOP
		n := 1;
		LOOP
			suffix := ' (' || left(clash.account, 24) || CASE WHEN n > 1 THEN ' ' || n ELSE '' END || ')';
			candidate := left(clash.name, 60 - length(suffix)) || suffix;
			EXIT WHEN NOT EXISTS (SELECT 1 FROM "virtual_presets" WHERE "owner_id" = clash.owner_id AND lower("name") = lower(candidate));
			n := n + 1;
		END LOOP;
		UPDATE "virtual_presets" SET "name" = candidate WHERE "id" = clash.id;
	END LOOP;

	ALTER TABLE "virtual_presets" ALTER COLUMN "owner_id" SET NOT NULL;
	ALTER TABLE "virtual_presets" ADD CONSTRAINT "virtual_presets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
	ALTER TABLE "virtual_presets" DROP COLUMN "account_id";
	CREATE UNIQUE INDEX "virtual_presets_owner_name" ON "virtual_presets" USING btree ("owner_id", lower("name"));
END
$$;
