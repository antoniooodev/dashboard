CREATE TABLE vault_terminal_departures (
  identity_id uuid NOT NULL REFERENCES identities,
  workspace_id uuid NOT NULL,
  membership_revision integer NOT NULL,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (identity_id,workspace_id,membership_revision),
  FOREIGN KEY (workspace_id,identity_id) REFERENCES memberships(workspace_id,user_id)
);
CREATE INDEX vault_terminal_departures_latest ON vault_terminal_departures(identity_id,sequence DESC);

ALTER TABLE vault_terminal_departures ENABLE ROW LEVEL SECURITY;
ALTER TABLE vault_terminal_departures FORCE ROW LEVEL SECURITY;
CREATE POLICY read_vault_terminal_departures ON vault_terminal_departures FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_vault_terminal_departures ON vault_terminal_departures FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION record_vault_terminal_departure() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  -- Serialize termination of two memberships belonging to the same identity.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.user_id::text,97127));
  INSERT INTO public.vault_terminal_departures(identity_id,workspace_id,membership_revision)
    SELECT NEW.user_id,NEW.workspace_id,NEW.status_revision
    WHERE NOT EXISTS (
      SELECT FROM public.memberships m
      JOIN public.workspaces w ON w.id=m.workspace_id AND w.active
      WHERE m.user_id=NEW.user_id AND m.active
    )
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION record_vault_terminal_departure() FROM PUBLIC;

CREATE TRIGGER record_vault_terminal_departure
AFTER UPDATE OF revoked_at ON memberships
FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION record_vault_terminal_departure();

CREATE FUNCTION vault_identity_last_departure(provider text, principal text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('id',d.id,'occurred_at',d.occurred_at)
  FROM public.identities i
  JOIN public.vault_terminal_departures d ON d.identity_id=i.id
  WHERE i.issuer=provider AND i.subject=principal
  ORDER BY d.sequence DESC LIMIT 1
$$;
REVOKE ALL ON FUNCTION vault_identity_last_departure(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION vault_identity_last_departure(text,text) TO dashboard_runtime;
