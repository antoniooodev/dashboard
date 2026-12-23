ALTER TABLE account_events ADD COLUMN notice_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD UNIQUE(user_id,notice_id);
ALTER TABLE account_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_events FORCE ROW LEVEL SECURITY;
CREATE POLICY own_account_event ON account_events USING (user_id=app_user_id());

CREATE TABLE account_notice_reads (
  user_id uuid NOT NULL, notice_id uuid NOT NULL,
  PRIMARY KEY(user_id,notice_id),
  FOREIGN KEY(user_id,notice_id) REFERENCES account_events(user_id,notice_id) ON DELETE CASCADE
);
ALTER TABLE account_notice_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_notice_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY own_account_notice_read ON account_notice_reads USING (user_id=app_user_id());
GRANT SELECT,INSERT ON account_notice_reads TO dashboard_runtime;
