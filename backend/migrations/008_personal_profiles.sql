CREATE TABLE profile_preferences (
  user_id uuid PRIMARY KEY REFERENCES identities,
  display_name text NOT NULL CHECK(length(display_name) BETWEEN 1 AND 80),
  timezone text NOT NULL,
  version integer NOT NULL DEFAULT 1
);
ALTER TABLE profile_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE profile_preferences FORCE ROW LEVEL SECURITY;
CREATE POLICY own_profile ON profile_preferences USING (user_id=app_user_id());
GRANT SELECT,INSERT ON profile_preferences TO dashboard_runtime;
GRANT UPDATE(display_name,timezone,version) ON profile_preferences TO dashboard_runtime;
