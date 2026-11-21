CREATE TABLE workspace_settings_audit_readers (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_settings_audit_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_settings_audit_readers FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_settings_audit_grants ON workspace_settings_audit_readers
  TO CURRENT_USER USING (true);

CREATE FUNCTION can_read_workspace_settings_audit(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND EXISTS (
    SELECT FROM public.workspace_settings_audit_readers r
    WHERE r.workspace_id=target AND r.user_id=public.app_user_id() AND r.expires_at>statement_timestamp()
  )
$$;
REVOKE ALL ON FUNCTION can_read_workspace_settings_audit(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_read_workspace_settings_audit(uuid) TO dashboard_runtime;

CREATE VIEW workspace_settings_audit_entries AS
  SELECT e.workspace_id, 'module'::text AS source, e.module AS entry_key, e.revision,
    e.occurred_at, e.actor_id, NULL::uuid AS member_id,
    jsonb_build_object('module',e.module,'enabled',e.enabled) AS change
  FROM workspace_module_changes e
  UNION ALL
  SELECT e.workspace_id, 'calendar_publisher',
    encode(sha256(uuid_send(e.workspace_id)||uuid_send(e.member_id)),'hex'), e.revision,
    e.occurred_at, e.actor_id, e.member_id, jsonb_build_object('enabled',e.enabled)
  FROM workspace_calendar_publisher_events e
  UNION ALL
  SELECT e.workspace_id, 'storage_quota', '-', e.revision, e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object('previousQuotaBytes',e.previous_quota_bytes::text,'quotaBytes',e.quota_bytes::text)
  FROM workspace_storage_quota_events e
  UNION ALL
  SELECT e.workspace_id, 'timezone', '-', e.revision, e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object('previousTimezone',e.previous_timezone,'timezone',e.timezone)
  FROM workspace_timezone_changes e;

CREATE INDEX workspace_module_changes_recent
  ON workspace_module_changes(workspace_id,occurred_at DESC);
CREATE INDEX workspace_calendar_publisher_events_recent
  ON workspace_calendar_publisher_events(workspace_id,occurred_at DESC);
CREATE INDEX workspace_storage_quota_events_recent
  ON workspace_storage_quota_events(workspace_id,occurred_at DESC);
CREATE INDEX workspace_timezone_changes_recent
  ON workspace_timezone_changes(workspace_id,occurred_at DESC);

CREATE FUNCTION read_workspace_settings_audit(
  target uuid, session_digest text, source_filter text,
  cursor_source text, cursor_key text, cursor_revision integer
) RETURNS TABLE(source text, entry_key text, revision integer, occurred_at timestamptz,
  actor_name text, target_name text, change jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cursor_time timestamptz;
BEGIN
  IF public.can_read_workspace_settings_audit(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace settings audit access denied';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.sessions s JOIN public.identities i ON i.id=s.user_id
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND i.enabled
      AND s.expires_at>statement_timestamp() AND s.last_active_at>statement_timestamp()-interval '30 minutes'
      AND s.membership_mfa
      AND s.authenticated_at BETWEEN statement_timestamp()-interval '10 minutes' AND statement_timestamp()
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
  IF source_filter IS NOT NULL AND source_filter NOT IN ('module','calendar_publisher','storage_quota','timezone') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit source';
  END IF;
  IF cursor_source IS NOT NULL OR cursor_key IS NOT NULL OR cursor_revision IS NOT NULL THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_settings_audit_entries e
    WHERE e.workspace_id=target AND e.source=cursor_source AND e.entry_key=cursor_key
      AND e.revision=cursor_revision AND (source_filter IS NULL OR e.source=source_filter);
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit cursor';
    END IF;
  END IF;
  RETURN QUERY
    SELECT e.source,e.entry_key,e.revision,e.occurred_at,a.name,m.name,e.change
    FROM (
      SELECT p.* FROM public.workspace_settings_audit_entries p
      WHERE p.workspace_id=target AND (source_filter IS NULL OR p.source=source_filter)
        AND (cursor_time IS NULL OR (p.occurred_at,p.source,p.entry_key,p.revision)
          < (cursor_time,cursor_source,cursor_key,cursor_revision))
      ORDER BY p.occurred_at DESC,p.source DESC,p.entry_key DESC,p.revision DESC LIMIT 51
    ) e
    LEFT JOIN public.identities a ON a.id=e.actor_id
    LEFT JOIN public.identities m ON m.id=e.member_id
    ORDER BY e.occurred_at DESC,e.source DESC,e.entry_key DESC,e.revision DESC;
END $$;
REVOKE ALL ON FUNCTION read_workspace_settings_audit(uuid,text,text,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_settings_audit(uuid,text,text,text,text,integer) TO dashboard_runtime;
