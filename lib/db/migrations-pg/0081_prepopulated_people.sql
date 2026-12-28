-- People an admin loaded on Admin > Ingestion were stored as if Claude telemetry had brought them.
-- Those nothing has been heard from yet get their own source; it changes to the real one when they arrive.
UPDATE users SET source = 'prepopulated' WHERE source = 'otel' AND last_seen_at IS NULL;
