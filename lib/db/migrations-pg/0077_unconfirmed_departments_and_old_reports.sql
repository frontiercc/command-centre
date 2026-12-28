-- 1. department_source gains 'telemetry': a department only the person's own computer has sent. It
-- opens nothing until the directory sync or an admin confirms it (lib/auth/roles.ts). This marks the
-- accounts telemetry created before that was recorded and that nobody has ever signed in with, so no
-- one using the Hub today loses a page. Not those an admin loaded (Admin > Ingestion > Pre-populate
-- users) or whose department has been changed since.
-- Telemetry creates accounts as 'pulse', the import as 'cowork'. The activity record is marked with it.
WITH marked AS (
  UPDATE admin_users au SET department_source = 'telemetry'
  WHERE au.department IS NOT NULL AND btrim(au.department) <> ''
    AND au.department_source IS NULL
    AND au.role = 'pulse'
    AND au.password_hash = '__otel_pending__' AND au.sso_enabled = 0 AND au.last_login_at IS NULL
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = au.id)
    AND NOT EXISTS (SELECT 1 FROM department_history h WHERE h.admin_user_id = au.id)
  RETURNING au.id, au.department
)
UPDATE users u SET department_source = 'telemetry'
FROM marked m
WHERE u.id = m.id AND u.department = m.department AND u.department_source IS NULL;
--> statement-breakpoint
-- 2. Reports written before 1.10.1 could repeat what one person spent, in the text Claude wrote.
-- One with a dollar amount in the same paragraph as a person's name or email is for admins and
-- managers only from now on, as reports with a cost section already are.
-- The paragraph before counts as well, since a person's name is often a heading. Each paragraph is
-- put into plain words once, then the names are looked for in it.
WITH known AS MATERIALIZED (
  SELECT DISTINCT btrim(lower(regexp_replace(n, '[^[:alnum:]@-]+', ' ', 'g'))) AS name
  FROM (SELECT display_name AS n FROM users UNION SELECT email FROM users
        UNION SELECT display_name FROM admin_users UNION SELECT email::text FROM admin_users) x
  WHERE n IS NOT NULL
), paragraphs AS MATERIALIZED (
  SELECT r.id, p.txt, lag(p.txt) OVER (PARTITION BY r.id ORDER BY p.n) AS before
  FROM reports r
  CROSS JOIN LATERAL regexp_split_to_table(r.content_md || E'\n\n' || COALESCE(r.content_summary, ''), E'\n[ \t]*\n') WITH ORDINALITY AS p(txt, n)
  WHERE r.manager_only = 0
), spend AS MATERIALIZED (
  SELECT id, regexp_split_to_array(btrim(lower(regexp_replace(COALESCE(before, '') || ' | ' || txt, '[^[:alnum:]@-]+', ' ', 'g'))), ' ') AS words
  FROM paragraphs
  WHERE txt ~* '(\$|USD) ?[0-9]' OR txt ~* '[0-9] ?(USD|dollars)'
), named AS MATERIALIZED (
  SELECT split_part(name, ' ', 1) AS first_word, string_to_array(name, ' ') AS words
  FROM known
  WHERE length(name) > 1
    AND name NOT IN ('claude', 'cowork', 'code', 'codex', 'chat', 'work', 'chatgpt', 'claude code', 'claude cowork', 'claude chat')
)
-- A name is looked for only where its first word stands.
UPDATE reports r SET manager_only = 1
WHERE r.id IN (
  SELECT s.id
  FROM spend s
  CROSS JOIN LATERAL unnest(s.words) WITH ORDINALITY AS w(word, i)
  JOIN named n ON n.first_word = w.word
  WHERE s.words[w.i::int : w.i::int + cardinality(n.words) - 1] = n.words
);
