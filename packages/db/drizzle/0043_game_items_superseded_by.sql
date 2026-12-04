ALTER TABLE "game_items" ADD COLUMN "superseded_by" integer;--> statement-breakpoint
UPDATE "game_items" SET "variant" = NULL WHERE "variant"->>'kind' = 'version';
