ALTER TABLE profile_preferences
  ADD COLUMN language text NOT NULL DEFAULT 'it' CHECK (language IN ('it','en')),
  ADD COLUMN avatar_color text NOT NULL DEFAULT 'violet' CHECK (avatar_color IN ('violet','blue','teal','amber'));

GRANT UPDATE(language,avatar_color) ON profile_preferences TO dashboard_runtime;
