-- Agent actions (lib/agent-actions/): which AI agent ran which command, on which machine, and why,
-- for looking into an incident from the Audit Log. One row per tool call, written only while
-- Admin > Ingestion "Record what AI agents do" is on (config agent_actions_enabled, off by default).
-- command and reason are masked before storage; file contents, command output and connector
-- arguments are never stored. Rows are deleted with the session's prompts by retention, in both modes.
CREATE TABLE IF NOT EXISTS "agent_actions" (
  "id" text PRIMARY KEY NOT NULL,
  "user_id" text NOT NULL,
  "surface" text NOT NULL,
  "source" text NOT NULL,
  "session_id" text NOT NULL,
  "prompt_id" text,
  "occurred_at" bigint NOT NULL,
  "occurred_ms" bigint,
  "tool_name" text NOT NULL,
  "connector" text,
  "command" text,
  "reason" text,
  "hidden" text,
  "outcome" text NOT NULL,
  "decided_by" text,
  "agent_id" text,
  "agent_name" text,
  "client" text,
  "machine_name" text,
  "machine_id" text,
  "ingested_at" bigint DEFAULT EXTRACT(epoch FROM now())::bigint NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_agent_actions_time" ON "agent_actions" ("occurred_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_agent_actions_user_time" ON "agent_actions" ("user_id", "occurred_at");
