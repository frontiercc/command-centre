-- Security alert checks still to be made (lib/alerts/alert-checks.ts): written with the prompt they
-- are about and deleted once made, so a restart loses none. A row goes with its prompt.
CREATE TABLE IF NOT EXISTS "alert_checks" (
  "id" text PRIMARY KEY NOT NULL,
  "message_id" text NOT NULL REFERENCES "cowork_messages"("id") ON DELETE CASCADE,
  "user_id" text,
  "kind" text NOT NULL,
  "surface" text NOT NULL,
  "payload" text NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "claimed_at" bigint,
  "created_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_alert_checks_created" ON "alert_checks" ("created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_alert_checks_message" ON "alert_checks" ("message_id");
