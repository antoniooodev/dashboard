-- The seat count, limit and modules stay with the Owner who also operates the workspace.
-- A holding keeps its name private from readers who do not operate it.
CREATE FUNCTION describe_platform_workspaces(session_digest text,targets uuid[])
RETURNS TABLE(id uuid,holding jsonb,members integer,member_limit integer,modules text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        is_owner boolean := public.platform_owner_can_manage(session_digest);
BEGIN
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN QUERY
  SELECT g.workspace_id,
    CASE WHEN l.holding_id IS NOT NULL THEN jsonb_build_object('name',(
      SELECT h.name FROM public.holdings h JOIN public.platform_holding_operators o ON o.holding_id=h.id
      WHERE h.id=l.holding_id AND o.operator_id=actor AND o.expires_at>statement_timestamp()
    )) END,
    CASE WHEN is_owner THEN public.count_workspace_seats(g.workspace_id) END,
    CASE WHEN is_owner THEN (
      SELECT e.member_limit FROM public.workspace_member_limit_events e
      WHERE e.workspace_id=g.workspace_id ORDER BY e.revision DESC LIMIT 1
    ) END,
    CASE WHEN is_owner THEN ARRAY(
      SELECT m.module::text FROM public.workspace_modules m WHERE m.workspace_id=g.workspace_id ORDER BY 1
    ) END
  FROM public.platform_workspace_operators g
  LEFT JOIN public.workspace_holding_links l ON l.workspace_id=g.workspace_id
  WHERE g.workspace_id=ANY(targets) AND g.operator_id=actor AND g.expires_at>statement_timestamp();
END $$;

-- Governance records keep identifiers. The Owner reads them with the current names.
CREATE FUNCTION name_governance_records(session_digest text,accounts uuid[],scopes uuid[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform governance access denied';
  END IF;
  RETURN jsonb_build_object(
    'accounts',coalesce((SELECT jsonb_object_agg(i.id,i.name) FROM public.identities i WHERE i.id=ANY(accounts)),'{}'),
    'scopes',coalesce((SELECT jsonb_object_agg(s.id,s.name) FROM (
      SELECT w.id,w.name FROM public.workspaces w WHERE w.id=ANY(scopes)
      UNION ALL SELECT h.id,h.name FROM public.holdings h WHERE h.id=ANY(scopes)
    ) s),'{}'));
END $$;

CREATE FUNCTION has_workspace_operation_review_grant(session_digest text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(
    SELECT FROM public.active_session_user(session_digest,false) u
    JOIN public.workspace_operation_reviewers g ON g.reader_id=u.id
    WHERE u.id=public.app_user_id() AND g.expires_at>statement_timestamp()
  )
$$;

-- Requests that the reader can still decide, under the conditions of review_workspace_operation.
CREATE FUNCTION list_awaiting_workspace_operations(session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF public.has_workspace_operation_review_grant(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace operation review denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(item) ORDER BY item.occurred_at,item.operation_id) FROM (
    SELECT e.workspace_id,w.name AS workspace_name,e.operation_id,e.kind,e.occurred_at,i.name AS requested_by_name
    FROM public.workspace_operation_reviewers g
    JOIN public.workspaces w ON w.id=g.workspace_id
    JOIN public.workspace_operation_events e ON e.workspace_id=w.id AND e.revision=1
      AND e.workspace_revision=w.lifecycle_revision
    JOIN public.identities i ON i.id=e.actor_id
    WHERE g.reader_id=actor AND g.expires_at>statement_timestamp() AND e.actor_id<>actor
      AND e.occurred_at>statement_timestamp()-interval '24 hours'
      AND NOT EXISTS(SELECT FROM public.workspace_operation_events later
        WHERE (later.workspace_id,later.operation_id)=(e.workspace_id,e.operation_id) AND later.revision>1)
    ORDER BY e.occurred_at,e.operation_id LIMIT 50
  ) item),'[]'::jsonb);
END $$;

-- The latest check that a restore request can cite, under the conditions of request_workspace_operation.
CREATE FUNCTION read_workspace_restore_evidence(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_operator(target,session_digest);
  RETURN (SELECT jsonb_build_object('id',e.id,'occurred_at',e.occurred_at,'backup_point_at',e.backup_point_at)
    FROM public.platform_recovery_events e
    JOIN public.workspace_operation_integrity i ON (i.workspace_id,i.id,i.kind)=(e.workspace_id,e.id,'restore_preflight')
    WHERE e.workspace_id=target AND e.kind='restore_preflight' AND e.outcome='passed' AND e.objects_checked
      AND e.occurred_at>statement_timestamp()-interval '24 hours'
    ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1);
END $$;

REVOKE ALL ON FUNCTION describe_platform_workspaces(text,uuid[]),name_governance_records(text,uuid[],uuid[]),
  has_workspace_operation_review_grant(text),list_awaiting_workspace_operations(text),
  read_workspace_restore_evidence(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION describe_platform_workspaces(text,uuid[]),name_governance_records(text,uuid[],uuid[]),
  has_workspace_operation_review_grant(text),list_awaiting_workspace_operations(text),
  read_workspace_restore_evidence(uuid,text) TO dashboard_runtime;
