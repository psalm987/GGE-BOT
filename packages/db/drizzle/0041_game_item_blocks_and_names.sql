ALTER TABLE "game_items" ADD COLUMN "names" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "game_items" ALTER COLUMN "names" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "game_items" ADD COLUMN "blocked" jsonb DEFAULT '{"make":"unknownPrice","buy":"notSold"}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "game_items" ALTER COLUMN "blocked" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "game_items" DROP COLUMN "order_list";
