-- Records when an event was added. Earlier events keep no value, because their
-- creation time is unknown. The runtime role can read the column, not set it.
ALTER TABLE calendar_events ADD COLUMN created_at timestamptz;
ALTER TABLE calendar_events ALTER COLUMN created_at SET DEFAULT clock_timestamp();
