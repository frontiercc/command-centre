-- Everyone who already has a department counts as set by hand: it stays as it is, and nobody is asked
-- to confirm it. 0077 had to guess who set the older ones, and marked departments an admin had set as
-- sent by the person's own computer. From here on only a department telemetry sends for the first time
-- is unconfirmed. Someone the directory manages stays the directory's: when either of their two records
-- came from it, the other is left unmarked, since the sync skips a person with one set by hand.
UPDATE admin_users au
SET department_source = CASE
  WHEN au.linked_cowork_user_id IN (SELECT id FROM users WHERE department_source = 'directory')
    OR lower(au.email::text) IN (SELECT lower(email) FROM users WHERE department_source = 'directory' AND email IS NOT NULL)
  THEN NULL ELSE 'manual' END
WHERE btrim(COALESCE(au.department, '')) <> '' AND (au.department_source IS NULL OR au.department_source = 'telemetry');
--> statement-breakpoint
UPDATE users u
SET department_source = CASE
  WHEN u.id IN (SELECT linked_cowork_user_id FROM admin_users WHERE department_source = 'directory' AND linked_cowork_user_id IS NOT NULL)
    OR lower(u.email) IN (SELECT lower(email::text) FROM admin_users WHERE department_source = 'directory')
  THEN NULL ELSE 'manual' END
WHERE btrim(COALESCE(u.department, '')) <> '' AND (u.department_source IS NULL OR u.department_source = 'telemetry');
