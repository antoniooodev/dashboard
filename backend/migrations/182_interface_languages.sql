-- English becomes the main language. The interface had only Italian until now,
-- so a stored 'it' was the default of the column and nobody's choice.
ALTER TABLE profile_preferences
  DROP CONSTRAINT profile_preferences_language_check,
  ALTER COLUMN language SET DEFAULT 'en',
  ADD CONSTRAINT profile_preferences_language_check CHECK (language IN ('en','it','es','fr','de'));
-- Fail instead of skipping the rows that a policy would hide.
SET LOCAL row_security = off;
UPDATE profile_preferences SET language='en' WHERE language='it';
SET LOCAL row_security = on;
