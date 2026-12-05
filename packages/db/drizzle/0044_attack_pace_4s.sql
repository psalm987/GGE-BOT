-- The attack delay now runs from one cra to the next, and the defaults are 4 s plus up to 2 s (they were 4.5 + 2.5) with a
-- daily limit of 4,500 (it was 3,500). Saved options outrank defaults, so an account saved on the old defaults would keep
-- the old pace. Only a delay pair still at exactly 4.5 + 2.5 moves, and only a limit still at exactly 3500: any other
-- value was the player's choice.
UPDATE "plugin_settings"
SET "options" = "options" || '{"attackDelaySeconds": "4", "attackDelayRandomizationSeconds": "2"}'::jsonb
WHERE "plugin_key" = 'attack'
    AND "options"->>'attackDelaySeconds' = '4.5'
    AND "options"->>'attackDelayRandomizationSeconds' = '2.5';
--> statement-breakpoint
UPDATE "plugin_settings"
SET "options" = "options" || '{"attackLimit": "4500"}'::jsonb
WHERE "plugin_key" = 'attack'
    AND "options"->>'attackLimit' = '3500';
