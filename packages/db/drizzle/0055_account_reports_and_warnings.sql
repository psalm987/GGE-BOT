CREATE TABLE "runner_warnings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ts" timestamp with time zone DEFAULT now() NOT NULL,
	"level" text NOT NULL,
	"message" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ban_reports" ADD COLUMN "kind" text DEFAULT 'banned' NOT NULL;--> statement-breakpoint
CREATE INDEX "runner_warnings_ts" ON "runner_warnings" USING btree ("ts");