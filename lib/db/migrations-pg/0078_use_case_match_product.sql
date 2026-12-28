-- Each weekly match keeps its own product and working time. Both were looked up from the session's
-- own row, which retention removes long before the match (400 days), so the split by product no
-- longer added up to the total. NULL = not known. A session whose rows are already gone keeps NULL.
ALTER TABLE "use_case_week_matches" ADD COLUMN IF NOT EXISTS "product" text;--> statement-breakpoint
ALTER TABLE "use_case_week_matches" ADD COLUMN IF NOT EXISTS "active_secs" bigint;--> statement-breakpoint
-- How far into a Claude Chat conversation the time goes, so time after a clean-up is added to it.
ALTER TABLE "use_case_week_matches" ADD COLUMN IF NOT EXISTS "measured_to" bigint;--> statement-breakpoint
UPDATE use_case_week_matches s SET
  product = COALESCE(s.product, CASE
    WHEN s.session_id LIKE 'chatgpt:%' THEN 'chatgpt'
    WHEN s.session_id LIKE 'codex:%' THEN 'codex'
    WHEN EXISTS (SELECT 1 FROM cowork_session_stats c WHERE c.session_id = s.session_id) THEN 'cowork'
    WHEN EXISTS (SELECT 1 FROM code_session_stats d WHERE d.session_id = s.session_id) THEN 'code'
    ELSE (SELECT j.surface FROM use_case_session_judgements j WHERE j.session_id = s.session_id) END),
  active_secs = GREATEST(s.active_secs, (SELECT SUM(x.active_secs) FROM (
    SELECT active_secs FROM cowork_session_stats WHERE session_id = s.session_id
    UNION ALL SELECT active_secs FROM code_session_stats WHERE session_id = s.session_id
    UNION ALL SELECT active_secs FROM chatgpt_session_time WHERE session_id = s.session_id) x))
WHERE s.session_id <> '';
