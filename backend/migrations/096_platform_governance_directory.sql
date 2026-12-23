CREATE FUNCTION list_platform_governance_scopes(session_digest text,scope_kind text,search_text text,after_scope uuid)
RETURNS TABLE(id uuid,name text,state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform governance access denied';
  END IF;
  IF scope_kind IS NULL OR scope_kind NOT IN ('workspace','holding') OR length(search_text)>160 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid platform scope query';
  END IF;
  RETURN QUERY
    SELECT scope.id,scope.name,scope.state
    FROM (
      SELECT w.id,w.name,w.lifecycle AS state FROM public.workspaces w WHERE scope_kind='workspace'
      UNION ALL
      SELECT h.id,h.name,h.lifecycle FROM public.holdings h WHERE scope_kind='holding'
    ) scope
    WHERE (search_text IS NULL OR strpos(lower(scope.name),lower(search_text))>0)
      AND (after_scope IS NULL OR scope.id>after_scope)
    ORDER BY scope.id LIMIT 51;
END $$;

CREATE INDEX platform_owner_audit_recent ON platform_owner_events(occurred_at DESC,revision DESC);
CREATE INDEX platform_delegation_audit_recent ON platform_delegation_events(occurred_at DESC);
CREATE UNIQUE INDEX platform_delegation_audit_cursor ON platform_delegation_events
  (encode(sha256(uuid_send(actor_id)||uuid_send(request_id)),'hex'));
CREATE INDEX workspace_role_audit_recent ON workspace_admin_role_events(occurred_at DESC);
CREATE UNIQUE INDEX workspace_role_audit_cursor ON workspace_admin_role_events
  (encode(sha256(uuid_send(actor_id)||uuid_send(request_id)),'hex'));
CREATE INDEX workspace_lifecycle_audit_recent ON workspace_lifecycle_events(occurred_at DESC);
CREATE INDEX holding_lifecycle_audit_recent ON holding_lifecycle_events(occurred_at DESC);
CREATE INDEX workspace_holding_audit_recent ON workspace_holding_events(occurred_at DESC);
CREATE INDEX workspace_default_audit_recent ON platform_workspace_default_events(occurred_at DESC,revision DESC);

CREATE VIEW platform_governance_audit_entries AS
  SELECT 'owner:'||lpad(e.revision::text,10,'0') AS event_key,e.occurred_at,e.kind,e.actor_id,
    e.nominee_id AS account_id,NULL::uuid AS scope_id,NULL::text AS delegation_kind,
    NULL::text AS previous_role,NULL::text AS next_role,NULL::text AS previous_state,NULL::text AS next_state
  FROM platform_owner_events e
  UNION ALL
  SELECT 'delegation:'||encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex'),e.occurred_at,
    CASE WHEN e.expires_at IS NULL THEN 'delegation_revoked' ELSE 'delegation_granted' END,
    e.actor_id,e.account_id,e.scope_id,e.kind,NULL,NULL,NULL,NULL
  FROM platform_delegation_events e
  UNION ALL
  SELECT 'workspace-role:'||encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex'),e.occurred_at,
    'workspace_role_changed',e.actor_id,e.account_id,e.workspace_id,NULL,e.previous_role,e.role,NULL,NULL
  FROM workspace_admin_role_events e
  UNION ALL
  SELECT 'defaults:'||lpad(e.revision::text,10,'0'),e.occurred_at,
    'workspace_defaults_changed',e.actor_id,NULL,NULL,NULL,NULL,NULL,NULL,NULL
  FROM platform_workspace_default_events e
  UNION ALL
  SELECT 'workspace:'||e.workspace_id::text||':'||lpad(e.revision::text,10,'0'),e.occurred_at,
    'workspace_lifecycle',e.actor_id,NULL,e.workspace_id,NULL,NULL,NULL,e.previous_state,e.state
  FROM workspace_lifecycle_events e
  UNION ALL
  SELECT 'holding:'||e.holding_id::text||':'||lpad(e.revision::text,10,'0'),e.occurred_at,
    'holding_lifecycle',e.actor_id,NULL,e.holding_id,NULL,NULL,NULL,e.previous_state,e.state
  FROM holding_lifecycle_events e
  UNION ALL
  SELECT 'association:'||e.workspace_id::text||':'||lpad(e.revision::text,10,'0'),e.occurred_at,
    CASE WHEN e.holding_id IS NULL THEN 'holding_detached'
      WHEN e.previous_holding_id IS NULL THEN 'holding_attached' ELSE 'holding_changed' END,
    e.actor_id,NULL,e.workspace_id,NULL,NULL,NULL,NULL,NULL
  FROM workspace_holding_events e;
REVOKE ALL ON platform_governance_audit_entries FROM PUBLIC;

CREATE FUNCTION read_platform_governance_audit(session_digest text,after_event text)
RETURNS TABLE(event_key text,occurred_at timestamptz,kind text,actor_id uuid,account_id uuid,
  scope_id uuid,delegation_kind text,previous_role text,next_role text,previous_state text,next_state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cursor_time timestamptz;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform governance access denied';
  END IF;
  IF after_event LIKE 'owner:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.platform_owner_events e
      WHERE e.revision=substring(after_event FROM 7)::bigint;
  ELSIF after_event LIKE 'defaults:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.platform_workspace_default_events e
      WHERE e.revision=substring(after_event FROM 10)::bigint;
  ELSIF after_event LIKE 'delegation:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.platform_delegation_events e
      WHERE encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex')=substring(after_event FROM 12);
  ELSIF after_event LIKE 'workspace-role:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_admin_role_events e
      WHERE encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex')=substring(after_event FROM 16);
  ELSIF after_event LIKE 'workspace:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_lifecycle_events e
      WHERE e.workspace_id=split_part(after_event,':',2)::uuid AND e.revision=split_part(after_event,':',3)::bigint;
  ELSIF after_event LIKE 'holding:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.holding_lifecycle_events e
      WHERE e.holding_id=split_part(after_event,':',2)::uuid AND e.revision=split_part(after_event,':',3)::bigint;
  ELSIF after_event LIKE 'association:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_holding_events e
      WHERE e.workspace_id=split_part(after_event,':',2)::uuid AND e.revision=split_part(after_event,':',3)::bigint;
  END IF;
  IF after_event IS NOT NULL AND cursor_time IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid platform governance audit cursor';
  END IF;
  RETURN QUERY
    SELECT e.* FROM public.platform_governance_audit_entries e
    WHERE cursor_time IS NULL OR (e.occurred_at,e.event_key)<(cursor_time,after_event)
    ORDER BY e.occurred_at DESC,e.event_key DESC LIMIT 51;
END $$;

REVOKE ALL ON FUNCTION list_platform_governance_scopes(text,text,text,uuid),
  read_platform_governance_audit(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_platform_governance_scopes(text,text,text,uuid),
  read_platform_governance_audit(text,text) TO dashboard_runtime;
