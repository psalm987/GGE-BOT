DO $$
BEGIN
	IF NOT EXISTS (
		SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
		WHERE t.typname = 'attack_plugin_cap' AND e.enumlabel = '6'
	) THEN
		RETURN;
	END IF;

	DROP TRIGGER users_attack_cap_notify_desired ON users;
	ALTER TYPE "public"."attack_plugin_cap" RENAME TO "attack_plugin_cap_old";
	CREATE TYPE "public"."attack_plugin_cap" AS ENUM('4', '8', 'none');

	ALTER TABLE "app_settings" ALTER COLUMN "attack_plugin_cap" DROP DEFAULT;
	ALTER TABLE "app_settings" ALTER COLUMN "attack_plugin_cap" SET DATA TYPE "public"."attack_plugin_cap"
		USING (CASE "attack_plugin_cap"::text WHEN '4' THEN '8' WHEN '6' THEN '8' ELSE "attack_plugin_cap"::text END)::"public"."attack_plugin_cap";
	ALTER TABLE "app_settings" ALTER COLUMN "attack_plugin_cap" SET DEFAULT '8';

	ALTER TABLE "users" ALTER COLUMN "attack_plugin_cap" SET DATA TYPE "public"."attack_plugin_cap"
		USING (CASE "attack_plugin_cap"::text WHEN '4' THEN '8' WHEN '6' THEN '8' ELSE "attack_plugin_cap"::text END)::"public"."attack_plugin_cap";

	DROP TYPE "public"."attack_plugin_cap_old";
	CREATE TRIGGER users_attack_cap_notify_desired AFTER UPDATE OF attack_plugin_cap ON users
		FOR EACH STATEMENT EXECUTE FUNCTION gge_notify_desired();
END
$$;
