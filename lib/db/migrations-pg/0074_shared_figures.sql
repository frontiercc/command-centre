-- Finished page figures shared by every copy of the Hub (lib/shared-figures.ts). UNLOGGED: they can
-- always be worked out again, so they are left out of the write-ahead log and start empty after a crash.
CREATE UNLOGGED TABLE IF NOT EXISTS "shared_figures" (
  "key" text NOT NULL,
  "build" text NOT NULL,
  "value" bytea NOT NULL,
  "computed_at" bigint NOT NULL,
  "seq" bigint NOT NULL,
  CONSTRAINT "shared_figures_pkey" PRIMARY KEY ("key", "build")
);
--> statement-breakpoint
-- When figures were last cleared, by key prefix, so every copy drops what it holds in memory.
CREATE TABLE IF NOT EXISTS "figure_clears" (
  "prefix" text PRIMARY KEY NOT NULL,
  "seq" bigserial NOT NULL
);
