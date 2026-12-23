CREATE TABLE calendar_provider_sources (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('google','microsoft')),
  access_epoch text NOT NULL,
  flow_digest text CHECK (flow_digest ~ '^[0-9a-f]{64}$'),
  flow_session uuid,
  flow_expires_at timestamptz,
  flow_claimed boolean NOT NULL DEFAULT false,
  synced_at timestamptz,
  events jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(events)='array' AND jsonb_array_length(events)<=500),
  PRIMARY KEY(workspace_id,user_id,provider),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE,
  CHECK (num_nonnulls(flow_digest,flow_session,flow_expires_at) IN (0,3))
);
CREATE UNIQUE INDEX calendar_provider_flow_digest ON calendar_provider_sources(flow_digest) WHERE flow_digest IS NOT NULL;
ALTER TABLE calendar_provider_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_provider_sources FORCE ROW LEVEL SECURITY;
CREATE POLICY own_calendar_provider_sources ON calendar_provider_sources TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
CREATE POLICY control_calendar_provider_sources ON calendar_provider_sources TO CURRENT_USER USING (true);
GRANT SELECT,INSERT,UPDATE,DELETE ON calendar_provider_sources TO dashboard_runtime;

CREATE FUNCTION calendar_provider_epoch(w uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT concat_ws(':',m.status_revision,s.lifecycle_revision,coalesce((
    SELECT max(c.revision) FROM public.workspace_module_changes c WHERE c.workspace_id=w AND c.module='calendar'
  ),0)) FROM public.memberships m JOIN public.workspaces s ON s.id=m.workspace_id
  WHERE (m.workspace_id,m.user_id)=(w,public.app_user_id())
    AND public.active_workspace_member(m.user_id,w)
    AND public.workspace_module_enabled(w,'calendar');
$$;
REVOKE ALL ON FUNCTION calendar_provider_epoch(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION calendar_provider_epoch(uuid) TO dashboard_runtime;

CREATE FUNCTION claim_calendar_provider_source(session_digest text,state_digest text,kind text)
RETURNS TABLE(workspace_id uuid,access_epoch text)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  UPDATE public.calendar_provider_sources s SET flow_claimed=true
  FROM public.sessions session_row
  WHERE s.user_id=public.app_user_id() AND s.provider=kind AND s.flow_digest=state_digest
    AND NOT s.flow_claimed AND s.flow_expires_at>now() AND s.access_epoch=public.calendar_provider_epoch(s.workspace_id)
    AND (session_row.id,session_row.user_id,session_row.digest)=(s.flow_session,s.user_id,session_digest)
    AND session_row.expires_at>now() AND session_row.last_active_at>now()-interval '30 minutes'
  RETURNING s.workspace_id,s.access_epoch;
$$;
REVOKE ALL ON FUNCTION claim_calendar_provider_source(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION claim_calendar_provider_source(text,text,text) TO dashboard_runtime;
