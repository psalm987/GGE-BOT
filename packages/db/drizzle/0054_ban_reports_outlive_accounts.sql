ALTER TABLE "ban_reports" DROP CONSTRAINT "ban_reports_account_id_game_accounts_id_fk";
--> statement-breakpoint
ALTER TABLE "ban_reports" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "ban_reports" ADD COLUMN "account_name" text;--> statement-breakpoint
ALTER TABLE "ban_reports" ADD COLUMN "server_id" integer;--> statement-breakpoint
UPDATE "ban_reports" SET "owner_id" = a."owner_id", "account_name" = a."name", "server_id" = a."server_id" FROM "game_accounts" a WHERE a."id" = "ban_reports"."account_id";--> statement-breakpoint
ALTER TABLE "ban_reports" ALTER COLUMN "owner_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ban_reports" ALTER COLUMN "account_name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ban_reports" ALTER COLUMN "server_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "ban_reports" ADD CONSTRAINT "ban_reports_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ban_reports" ADD CONSTRAINT "ban_reports_server_id_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."servers"("id") ON DELETE no action ON UPDATE no action;
