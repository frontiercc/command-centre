-- Ask the data's log keeps the names of the lookups that ran, not what they were asked for: when a
-- question was declined, that held the reason shown as the answer. The rows already stored lose it too.
-- Row by row: one that PostgreSQL cannot read as JSON is emptied, and never stops the Hub starting.
DO $$
DECLARE r record; names text;
BEGIN
  FOR r IN SELECT id, lookups_json FROM ask_log WHERE lookups_json LIKE '%"input"%' LOOP
    BEGIN
      SELECT COALESCE(jsonb_agg(jsonb_build_object('name', l.value -> 'name') ORDER BY l.ord), '[]'::jsonb)::text INTO names
      FROM jsonb_array_elements(r.lookups_json::jsonb) WITH ORDINALITY AS l(value, ord);
    EXCEPTION WHEN data_exception OR invalid_text_representation THEN
      names := '[]';
    END;
    UPDATE ask_log SET lookups_json = names WHERE id = r.id;
  END LOOP;
END $$;
