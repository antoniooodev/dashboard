ALTER TABLE workspaces ADD COLUMN lifecycle text,
  ADD COLUMN lifecycle_revision integer NOT NULL DEFAULT 1 CHECK (lifecycle_revision>0);

UPDATE workspaces SET lifecycle=CASE WHEN active THEN 'active' ELSE 'suspended' END;
ALTER TABLE workspaces ALTER COLUMN lifecycle SET NOT NULL,
  ADD CHECK (lifecycle IN ('draft','active','suspended','archived')),
  ADD CHECK (active=(lifecycle='active'));

CREATE FUNCTION synchronize_workspace_lifecycle() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.lifecycle := coalesce(NEW.lifecycle,CASE WHEN NEW.active THEN 'active' ELSE 'suspended' END);
  ELSE
    -- Legacy maintenance can still write the active flag while the new API writes lifecycle.
    IF NEW.lifecycle=OLD.lifecycle AND NEW.active IS DISTINCT FROM OLD.active THEN
      NEW.lifecycle := CASE WHEN NEW.active THEN 'active' ELSE 'suspended' END;
    END IF;
    NEW.lifecycle_revision := CASE WHEN ROW(NEW.name,NEW.lifecycle) IS DISTINCT FROM ROW(OLD.name,OLD.lifecycle)
      THEN OLD.lifecycle_revision+1 ELSE OLD.lifecycle_revision END;
  END IF;
  NEW.active := NEW.lifecycle='active';
  RETURN NEW;
END $$;

CREATE TRIGGER synchronize_workspace_lifecycle BEFORE INSERT OR UPDATE ON workspaces
  FOR EACH ROW EXECUTE FUNCTION synchronize_workspace_lifecycle();

CREATE TABLE platform_workspace_provisioners (
  operator_id uuid PRIMARY KEY REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at))
);
CREATE TABLE platform_workspace_operators (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  operator_id uuid NOT NULL REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,operator_id)
);
CREATE INDEX platform_workspace_operators_by_actor ON platform_workspace_operators(operator_id,workspace_id);
CREATE TABLE workspace_lifecycle_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  previous_name text,
  previous_state text,
  name text NOT NULL,
  state text NOT NULL,
  request_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,revision)
);
CREATE UNIQUE INDEX workspace_lifecycle_creation_receipt ON workspace_lifecycle_events(actor_id,request_id)
  WHERE request_id IS NOT NULL;

ALTER TABLE platform_workspace_provisioners ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_workspace_provisioners FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_workspace_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_workspace_operators FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_lifecycle_events FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_workspace_creators ON platform_workspace_provisioners TO CURRENT_USER USING(true);
CREATE POLICY provision_workspace_operators ON platform_workspace_operators TO CURRENT_USER USING(true);
CREATE POLICY read_workspace_lifecycle_events ON workspace_lifecycle_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_workspace_lifecycle_events ON workspace_lifecycle_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION has_platform_workspace_grant(session_digest text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.active_session_user(session_digest,false) u WHERE u.id=public.app_user_id() AND (
      EXISTS (SELECT FROM public.platform_workspace_provisioners p WHERE p.operator_id=u.id AND p.expires_at>statement_timestamp())
      OR EXISTS (SELECT FROM public.platform_workspace_operators g WHERE g.operator_id=u.id AND g.expires_at>statement_timestamp())
    )
  )
$$;

CREATE FUNCTION list_platform_workspaces(session_digest text, after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        can_create boolean;
BEGIN
  SELECT EXISTS(SELECT FROM public.platform_workspace_provisioners g
    WHERE g.operator_id=actor AND g.expires_at>statement_timestamp()) INTO can_create;
  IF NOT can_create AND NOT EXISTS(SELECT FROM public.platform_workspace_operators g
    WHERE g.operator_id=actor AND g.expires_at>statement_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN jsonb_build_object('can_create',can_create,'items',coalesce((
    SELECT jsonb_agg(to_jsonb(item) ORDER BY item.id) FROM (
      SELECT w.id,w.name,w.lifecycle AS state,w.lifecycle_revision AS revision
      FROM public.platform_workspace_operators g JOIN public.workspaces w ON w.id=g.workspace_id
      WHERE g.operator_id=actor AND g.expires_at>statement_timestamp()
        AND (after_id IS NULL OR w.id>after_id)
      ORDER BY w.id LIMIT 51
    ) item
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION create_platform_workspace(session_digest text, request_key uuid, next_name text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_row public.platform_workspace_provisioners%ROWTYPE;
        workspace_row public.workspaces%ROWTYPE;
        receipt public.workspace_lifecycle_events%ROWTYPE;
BEGIN
  IF request_key IS NULL OR next_name IS NULL OR length(btrim(next_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace name or request key';
  END IF;
  SELECT g.* INTO grant_row FROM public.platform_workspace_provisioners g
    WHERE g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace creation denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text,4671));
  IF grant_row.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace creation denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT e.* INTO receipt FROM public.workspace_lifecycle_events e WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    PERFORM 1 FROM public.platform_workspace_operators g WHERE g.operator_id=actor
      AND g.workspace_id=receipt.workspace_id AND g.expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied'; END IF;
    IF receipt.name<>btrim(next_name) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace creation key is already in use';
    END IF;
    SELECT w.* INTO workspace_row FROM public.workspaces w WHERE w.id=receipt.workspace_id;
  ELSE
    INSERT INTO public.workspaces(name,lifecycle) VALUES(btrim(next_name),'draft') RETURNING * INTO workspace_row;
    INSERT INTO public.platform_workspace_operators(workspace_id,operator_id,issued_by,expires_at)
      VALUES(workspace_row.id,actor,grant_row.issued_by,grant_row.expires_at);
    INSERT INTO public.workspace_lifecycle_events(workspace_id,revision,actor_id,name,state,request_id)
      VALUES(workspace_row.id,workspace_row.lifecycle_revision,actor,workspace_row.name,workspace_row.lifecycle,request_key);
  END IF;
  RETURN QUERY SELECT workspace_row.id,workspace_row.name,workspace_row.lifecycle,workspace_row.lifecycle_revision;
END $$;

CREATE FUNCTION change_platform_workspace(target uuid, session_digest text, expected_revision integer, next_name text, next_state text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_expires timestamptz;
        previous public.workspaces%ROWTYPE;
        changed public.workspaces%ROWTYPE;
        matching boolean;
BEGIN
  IF expected_revision IS NULL OR expected_revision<1 OR next_name IS NULL OR length(btrim(next_name)) NOT BETWEEN 1 AND 120
    OR next_state IS NULL OR next_state NOT IN ('draft','active','suspended','archived') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace change';
  END IF;
  SELECT g.expires_at INTO grant_expires FROM public.platform_workspace_operators g
    WHERE g.workspace_id=target AND g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  SELECT w.* INTO previous FROM public.workspaces w WHERE w.id=target FOR UPDATE;
  IF grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  matching := ROW(previous.name,previous.lifecycle)=ROW(btrim(next_name),next_state);
  IF matching AND (previous.lifecycle_revision=expected_revision OR (
    previous.lifecycle_revision-expected_revision=1 AND EXISTS (
      SELECT FROM public.workspace_lifecycle_events e WHERE e.workspace_id=target
        AND e.revision=previous.lifecycle_revision AND e.actor_id=actor
    ))) THEN
    RETURN QUERY SELECT previous.id,previous.name,previous.lifecycle,previous.lifecycle_revision;
    RETURN;
  END IF;
  IF previous.lifecycle_revision<>expected_revision OR previous.lifecycle_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace revision changed';
  END IF;
  IF previous.lifecycle<>next_state AND NOT (
    next_state='active' OR (previous.lifecycle='active' AND next_state='suspended')
    OR (previous.lifecycle IN ('active','suspended') AND next_state='archived')
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace transition unavailable';
  END IF;
  UPDATE public.workspaces w SET name=btrim(next_name),lifecycle=next_state
    WHERE w.id=target RETURNING * INTO changed;
  INSERT INTO public.workspace_lifecycle_events(workspace_id,revision,actor_id,previous_name,previous_state,name,state)
    VALUES(target,changed.lifecycle_revision,actor,previous.name,previous.lifecycle,changed.name,changed.lifecycle);
  RETURN QUERY SELECT changed.id,changed.name,changed.lifecycle,changed.lifecycle_revision;
END $$;

REVOKE ALL ON FUNCTION synchronize_workspace_lifecycle(),has_platform_workspace_grant(text),list_platform_workspaces(text,uuid),
  create_platform_workspace(text,uuid,text),change_platform_workspace(uuid,text,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_platform_workspace_grant(text),list_platform_workspaces(text,uuid),create_platform_workspace(text,uuid,text),
  change_platform_workspace(uuid,text,integer,text,text) TO dashboard_runtime;
