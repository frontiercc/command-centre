-- How far back a Claude session was read (lib/compliance/session-sync.ts): what an earlier read left
-- out stays out only where that read looked.
ALTER TABLE "compliance_sessions" ADD COLUMN IF NOT EXISTS "read_from" bigint;
