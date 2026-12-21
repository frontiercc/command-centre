-- Claude Cowork and Claude Code sessions from Anthropic's Compliance API (lib/compliance/session-sync.ts).
-- Each prompt row can carry the opening of Claude's reply (first 50 words, word count, whether it
-- holds a code block, the model), from the Compliance API or from Claude Code's OTel
-- assistant_response event. compliance_message_id links a row to the Compliance API message it was
-- matched to or created from, so a session read again never writes a prompt twice.
ALTER TABLE "cowork_messages"
  ADD COLUMN IF NOT EXISTS "compliance_message_id" text,
  ADD COLUMN IF NOT EXISTS "reply_opening" text,
  ADD COLUMN IF NOT EXISTS "reply_words" integer,
  ADD COLUMN IF NOT EXISTS "reply_has_code" integer,
  ADD COLUMN IF NOT EXISTS "reply_model" text;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "idx_cowork_messages_compliance_msg" ON "cowork_messages" ("compliance_message_id") WHERE "compliance_message_id" IS NOT NULL;
--> statement-breakpoint
-- One row per Compliance API session the sync has read, at the updated_at it read it.
-- The local list is always newest-created first, so a run cannot resume part-way through it;
-- this table lets a run skip sessions unchanged since they were read.
CREATE TABLE IF NOT EXISTS "compliance_sessions" (
  "id" text PRIMARY KEY NOT NULL,
  "family" text NOT NULL,
  "product_surface" text,
  "updated_at" text NOT NULL,
  "synced_at" bigint NOT NULL,
  "otel_seen" integer NOT NULL DEFAULT 0,
  "prompts" integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_compliance_sessions_updated" ON "compliance_sessions" ("updated_at");
