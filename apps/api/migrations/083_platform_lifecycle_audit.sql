CREATE TABLE platform_workspace_audit_readers (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  reader_id uuid NOT NULL REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,reader_id)
);
CREATE TABLE platform_holding_audit_readers (
  holding_id uuid NOT NULL REFERENCES holdings,
  reader_id uuid NOT NULL REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (holding_id,reader_id)
);
CREATE INDEX platform_workspace_audit_readers_by_actor ON platform_workspace_audit_readers(reader_id,workspace_id);
CREATE INDEX platform_holding_audit_readers_by_actor ON platform_holding_audit_readers(reader_id,holding_id);

ALTER TABLE platform_workspace_audit_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_workspace_audit_readers FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_holding_audit_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_holding_audit_readers FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_audit_readers ON platform_workspace_audit_readers TO CURRENT_USER USING(true);
CREATE POLICY provision_holding_audit_readers ON platform_holding_audit_readers TO CURRENT_USER USING(true);

CREATE FUNCTION has_platform_audit_grant(session_digest text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.active_session_user(session_digest,false) u WHERE u.id=public.app_user_id() AND (
      EXISTS (SELECT FROM public.platform_workspace_audit_readers g
        WHERE g.reader_id=u.id AND g.expires_at>statement_timestamp())
      OR EXISTS (SELECT FROM public.platform_holding_audit_readers g
        WHERE g.reader_id=u.id AND g.expires_at>statement_timestamp())
    )
  )
$$;

CREATE FUNCTION list_platform_audit_scopes(session_digest text, after_kind text, after_id uuid)
RETURNS TABLE(kind text,id uuid,name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF NOT public.has_platform_audit_grant(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform audit access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN QUERY SELECT scope.kind,scope.id,scope.name FROM (
    SELECT 'workspace'::text AS kind,w.id,w.name
    FROM public.platform_workspace_audit_readers g JOIN public.workspaces w ON w.id=g.workspace_id
    WHERE g.reader_id=actor AND g.expires_at>clock_timestamp()
    UNION ALL
    SELECT 'holding',h.id,h.name
    FROM public.platform_holding_audit_readers g JOIN public.holdings h ON h.id=g.holding_id
    WHERE g.reader_id=actor AND g.expires_at>clock_timestamp()
  ) scope
  WHERE after_id IS NULL OR (scope.kind,scope.id)>(after_kind,after_id)
  ORDER BY scope.kind,scope.id LIMIT 51;
END $$;

CREATE FUNCTION read_platform_audit(target_kind text,target uuid,session_digest text,after_kind text,after_revision integer)
RETURNS TABLE(kind text,revision integer,occurred_at timestamptz,event jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_expires timestamptz;
        after_time timestamptz;
BEGIN
  IF target_kind='workspace' THEN
    SELECT g.expires_at INTO grant_expires FROM public.platform_workspace_audit_readers g
    WHERE g.workspace_id=target AND g.reader_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  ELSIF target_kind='holding' THEN
    SELECT g.expires_at INTO grant_expires FROM public.platform_holding_audit_readers g
    WHERE g.holding_id=target AND g.reader_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  END IF;
  IF grant_expires IS NULL OR grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform audit access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  IF after_revision IS NOT NULL THEN
    IF target_kind='workspace' AND after_kind='lifecycle' THEN
      SELECT e.occurred_at INTO after_time FROM public.workspace_lifecycle_events e WHERE e.workspace_id=target AND e.revision=after_revision;
    ELSIF target_kind='workspace' AND after_kind='association' THEN
      SELECT e.occurred_at INTO after_time FROM public.workspace_holding_events e WHERE e.workspace_id=target AND e.revision=after_revision;
    ELSIF target_kind='holding' AND after_kind='lifecycle' THEN
      SELECT e.occurred_at INTO after_time FROM public.holding_lifecycle_events e WHERE e.holding_id=target AND e.revision=after_revision;
    END IF;
    IF after_time IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid audit cursor';
    END IF;
  END IF;

  RETURN QUERY
  WITH candidates(kind,revision,occurred_at,actor_id,previous_name,previous_state,name,state,previous_holding_id,holding_id) AS (
    SELECT 'lifecycle'::text,e.revision,e.occurred_at,e.actor_id,e.previous_name,e.previous_state,e.name,e.state,NULL::uuid,NULL::uuid
    FROM public.workspace_lifecycle_events e WHERE target_kind='workspace' AND e.workspace_id=target
    UNION ALL
    SELECT 'lifecycle',e.revision,e.occurred_at,e.actor_id,e.previous_name,e.previous_state,e.name,e.state,NULL::uuid,NULL::uuid
    FROM public.holding_lifecycle_events e WHERE target_kind='holding' AND e.holding_id=target
    UNION ALL
    SELECT 'association',e.revision,e.occurred_at,e.actor_id,NULL,NULL,NULL,NULL,e.previous_holding_id,e.holding_id
    FROM public.workspace_holding_events e WHERE target_kind='workspace' AND e.workspace_id=target
  ), page AS (
    SELECT c.* FROM candidates c
    WHERE after_time IS NULL OR (c.occurred_at,c.kind,c.revision)<(after_time,after_kind,after_revision)
    ORDER BY c.occurred_at DESC,c.kind DESC,c.revision DESC LIMIT 51
  )
  SELECT p.kind,p.revision,p.occurred_at,
    CASE p.kind
      WHEN 'lifecycle' THEN jsonb_build_object(
        'actor_id',p.actor_id,'previous_name',p.previous_name,'previous_state',p.previous_state,'name',p.name,'state',p.state
      )
      ELSE jsonb_build_object(
        'actor_id',p.actor_id,
        'action',CASE WHEN p.previous_holding_id IS NULL THEN 'attached' WHEN p.holding_id IS NULL THEN 'detached' ELSE 'moved' END,
        'previous_holding_id',(SELECT g.holding_id FROM public.platform_holding_audit_readers g
          WHERE g.holding_id=p.previous_holding_id AND g.reader_id=actor AND g.expires_at>clock_timestamp()),
        'holding_id',(SELECT g.holding_id FROM public.platform_holding_audit_readers g
          WHERE g.holding_id=p.holding_id AND g.reader_id=actor AND g.expires_at>clock_timestamp())
      )
    END
  FROM page p ORDER BY p.occurred_at DESC,p.kind DESC,p.revision DESC;
END $$;

REVOKE ALL ON FUNCTION has_platform_audit_grant(text),list_platform_audit_scopes(text,text,uuid),
  read_platform_audit(text,uuid,text,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_platform_audit_grant(text),list_platform_audit_scopes(text,text,uuid),
  read_platform_audit(text,uuid,text,text,integer) TO dashboard_runtime;
