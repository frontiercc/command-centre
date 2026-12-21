-- Pull requests AI helped write (lib/pulse/code/github-pr-assist.ts). One row per pull request
-- closed in the GitHub sync window: when it was opened, closed and merged, whether Claude or Codex
-- helped, the author's department at sync time (for the split by team), and when its commits were
-- last read (a sync reads a limited number, longest unread first). No title, description,
-- author, branch or commit is stored; commit messages are read in memory only to spot Claude
-- Code's attribution.
CREATE TABLE IF NOT EXISTS "github_pr_stats" (
  "repo" text NOT NULL,
  "pr_number" integer NOT NULL,
  "created_at" bigint NOT NULL,
  "closed_at" bigint NOT NULL,
  "merged_at" bigint,
  "assisted" text,
  "department" text,
  "synced_at" bigint NOT NULL,
  "commits_read_at" bigint,
  PRIMARY KEY ("repo", "pr_number")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_github_pr_stats_closed" ON "github_pr_stats" ("closed_at");
