-- The hourly Work Pulse run asks what was graded since the last one. Without an index on the time
-- it read a whole index of every grade ever made.
CREATE INDEX IF NOT EXISTS "idx_pulse_class_classified_at" ON "pulse_classifications" ("classified_at");
