-- Spec-driven steps seen in Claude Code and Codex (lib/pulse/code/spec-steps.ts): which approach, which
-- step and the feature's folder name (masked, '' when only a command was seen). Never a file's contents.
-- One row per session and step; seeing it again moves its times. Rows go with the session's prompts.
CREATE TABLE IF NOT EXISTS "code_spec_steps" (
  "user_id" text NOT NULL,
  "session_id" text NOT NULL,
  "product" text NOT NULL,
  "approach" text NOT NULL,
  "step" text NOT NULL,
  "feature" text DEFAULT '' NOT NULL,
  "first_at" bigint NOT NULL,
  "last_at" bigint NOT NULL,
  CONSTRAINT "code_spec_steps_pk" PRIMARY KEY ("user_id", "session_id", "approach", "step", "feature")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_code_spec_steps_last" ON "code_spec_steps" ("last_at");
