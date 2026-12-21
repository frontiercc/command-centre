-- How Claude's answers landed (lib/pulse/reply-outcomes.ts). Each prompt row whose reply was
-- judged carries the outcome (first time, after a correction, Claude asked back, gave up) and,
-- for a miss, the reason and a short note on what got in the way. AI-judged from the prompts that
-- followed the reply. Retention strip mode nulls miss_note with the content it describes.
ALTER TABLE "cowork_messages"
  ADD COLUMN IF NOT EXISTS "reply_outcome" text,
  ADD COLUMN IF NOT EXISTS "miss_reason" text,
  ADD COLUMN IF NOT EXISTS "miss_note" text;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_cowork_messages_reply_outcome" ON "cowork_messages" ("surface", "occurred_at") WHERE "reply_outcome" IS NOT NULL;
--> statement-breakpoint
-- One row per session the judge has read, at the last prompt time it read, so a session is judged
-- again only when it has new prompts. A failed read counts an attempt; three and it is left alone.
CREATE TABLE IF NOT EXISTS "reply_outcome_sessions" (
  "session_id" text PRIMARY KEY NOT NULL,
  "surface" text NOT NULL,
  "user_id" text,
  "last_at" bigint NOT NULL,
  "turns" integer NOT NULL DEFAULT 0,
  "judged" integer NOT NULL DEFAULT 0,
  "status" text NOT NULL,
  "attempts" integer NOT NULL DEFAULT 0,
  "model" text,
  "judged_at" bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_reply_outcome_sessions_last" ON "reply_outcome_sessions" ("last_at");
