-- Every connector call is counted. The unique index kept one row per connector tool per second in a
-- session, so parallel calls, and all of a turn's calls read from the Compliance API, became one.
-- Each writer now gives a call an id of its own, so a repeated delivery still adds nothing.
DROP INDEX IF EXISTS "idx_cowork_mcp_invocations_dedup";
--> statement-breakpoint
-- When the reply kept on a prompt was given, so an earlier reply arriving late never replaces it.
ALTER TABLE "cowork_messages" ADD COLUMN IF NOT EXISTS "reply_at" bigint;
