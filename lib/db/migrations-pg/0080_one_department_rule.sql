-- Work Pulse's weekly department rows were made of login accounts alone. From this version a person
-- whose department is only on their activity record counts too, and someone with two logins counts once.
-- This asks the next hourly run to recount the past weeks once to match (lib/pulse/aggregator/hourly.ts).
-- The number is when rows began to put people where they were in the week itself: 0 when all do.
-- A Hub that has never counted past weeks starts from nothing and needs no request.
INSERT INTO config (key, value)
SELECT 'pulse_weeks_settling', CASE WHEN value LIKE '-%' THEN substr(value, 2) ELSE '0' END || ':'
FROM config WHERE key = 'pulse_weeks_graded_since' AND value ~ '^-?[0-9]+$' AND value <> '0'
ON CONFLICT (key) DO NOTHING;
