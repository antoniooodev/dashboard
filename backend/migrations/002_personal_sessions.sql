ALTER TABLE sessions
  ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE,
  ADD COLUMN created_at timestamptz,
  ADD COLUMN browser_family text NOT NULL DEFAULT 'Unknown';
UPDATE sessions SET created_at = expires_at - interval '8 hours';
ALTER TABLE sessions ALTER COLUMN created_at SET DEFAULT now(),
                     ALTER COLUMN created_at SET NOT NULL;
CREATE INDEX sessions_by_user ON sessions(user_id, expires_at);
CREATE TABLE account_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES identities,
  kind text NOT NULL CHECK (kind IN ('signed_in','signed_out','session_revoked')),
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX account_events_by_user ON account_events(user_id, occurred_at DESC, id DESC);
GRANT SELECT,INSERT ON account_events TO dashboard_runtime;
