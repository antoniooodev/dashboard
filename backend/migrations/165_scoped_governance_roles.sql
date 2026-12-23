ALTER TABLE project_delegates ADD COLUMN expires_at timestamptz;
ALTER TABLE project_team_events ADD COLUMN expires_at timestamptz;

CREATE OR REPLACE FUNCTION project_manager(w uuid,p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT project_lead(w,p) OR EXISTS(SELECT FROM project_delegates d
   WHERE (d.workspace_id,d.project_id,d.user_id)=(w,p,app_user_id())
     AND (d.expires_at IS NULL OR d.expires_at>statement_timestamp()))
$$;

CREATE TABLE workspace_super_admin_grants (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  account_id uuid NOT NULL REFERENCES identities,
  expires_at timestamptz,
  revision integer NOT NULL CHECK(revision>0),
  PRIMARY KEY(workspace_id,account_id)
);

CREATE TABLE workspace_custom_roles (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 80),
  capabilities text[] NOT NULL CHECK (
    cardinality(capabilities) BETWEEN 1 AND 9 AND array_position(capabilities,NULL) IS NULL
    AND capabilities <@ ARRAY['membership.audit','modules.calendar','modules.chat','modules.finance','modules.meetings',
      'modules.notes','modules.projects','modules.storage','modules.tasks']::text[]
  ),
  active boolean NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  PRIMARY KEY(workspace_id,id)
);

CREATE TABLE workspace_custom_role_grants (
  workspace_id uuid NOT NULL,
  role_id uuid NOT NULL,
  account_id uuid NOT NULL,
  expires_at timestamptz,
  revision integer NOT NULL CHECK(revision>0),
  PRIMARY KEY(workspace_id,role_id,account_id),
  FOREIGN KEY(workspace_id,role_id) REFERENCES workspace_custom_roles,
  FOREIGN KEY(workspace_id,account_id) REFERENCES memberships
);

CREATE TABLE workspace_scoped_role_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  actor_id uuid NOT NULL REFERENCES identities,
  command text NOT NULL CHECK(command IN ('super_admin','custom_role','custom_grant')),
  subject_id uuid NOT NULL,
  role_id uuid,
  revision integer NOT NULL,
  state jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,id)
);

ALTER TABLE workspace_super_admin_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_super_admin_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_super_admin ON workspace_super_admin_grants TO CURRENT_USER USING(true);
ALTER TABLE workspace_custom_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_custom_roles FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_custom_roles ON workspace_custom_roles TO CURRENT_USER USING(true);
ALTER TABLE workspace_custom_role_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_custom_role_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_custom_grants ON workspace_custom_role_grants TO CURRENT_USER USING(true);
ALTER TABLE workspace_scoped_role_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_scoped_role_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_scoped_role_events ON workspace_scoped_role_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_scoped_role_event ON workspace_scoped_role_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION can_manage_delegated_workspace_roles(target uuid,session_digest text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.platform_owner_can_manage(session_digest) OR EXISTS(
   SELECT FROM public.workspace_super_admin_grants g
   JOIN public.identities i ON i.id=g.account_id AND i.enabled
   JOIN public.workspaces w ON w.id=g.workspace_id AND w.active
   JOIN public.sessions s ON s.user_id=i.id AND s.digest=session_digest
   WHERE (g.workspace_id,g.account_id)=(target,public.app_user_id())
     AND g.expires_at>statement_timestamp() AND s.expires_at>statement_timestamp()
     AND s.last_active_at>statement_timestamp()-interval '30 minutes'
 )
$$;

CREATE FUNCTION active_workspace_custom_capabilities(target uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT DISTINCT value FROM public.workspace_custom_role_grants g
 JOIN public.workspace_custom_roles r ON (r.workspace_id,r.id)=(g.workspace_id,g.role_id)
 CROSS JOIN LATERAL unnest(r.capabilities) value
 WHERE (g.workspace_id,g.account_id)=(target,public.app_user_id())
   AND public.permitted_workspace(target) AND r.active AND g.expires_at>statement_timestamp()
$$;

CREATE FUNCTION list_my_super_admin_workspaces() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT coalesce(jsonb_agg(to_jsonb(access) ORDER BY access.name,access.id),'[]')
 FROM (
   SELECT w.id,w.name FROM public.workspace_super_admin_grants g JOIN public.workspaces w ON w.id=g.workspace_id
   JOIN public.identities i ON i.id=g.account_id AND i.enabled
   WHERE g.account_id=public.app_user_id() AND g.expires_at>statement_timestamp() AND w.active
   ORDER BY w.name,w.id LIMIT 50
 ) access
$$;

CREATE FUNCTION read_scoped_workspace_roles(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE owner boolean := public.platform_owner_can_manage(session_digest);
BEGIN
  IF public.can_manage_delegated_workspace_roles(target,session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace role access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF NOT EXISTS(SELECT FROM public.workspaces w WHERE w.id=target AND w.active) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Workspace unavailable';
  END IF;
  RETURN jsonb_build_object('owner',owner,'members',coalesce((
    SELECT jsonb_agg(to_jsonb(member)) FROM (
      SELECT i.id,i.name,CASE WHEN EXISTS(
        SELECT FROM public.workspace_admin_roles a WHERE (a.workspace_id,a.user_id)=(target,i.id)
      ) THEN 'admin' ELSE 'user' END AS role
      FROM public.memberships m JOIN public.identities i ON i.id=m.user_id AND i.enabled
      WHERE m.workspace_id=target AND m.active AND m.revoked_at IS NULL AND i.id<>public.app_user_id()
      ORDER BY lower(i.name),i.id LIMIT 100
    ) member
  ),'[]'),'super_admins',CASE WHEN owner THEN coalesce((
    SELECT jsonb_agg(to_jsonb(g) - 'workspace_id' ORDER BY g.account_id) FROM public.workspace_super_admin_grants g
    WHERE g.workspace_id=target
  ),'[]') ELSE '[]' END,'roles',CASE WHEN owner THEN coalesce((
    SELECT jsonb_agg(to_jsonb(r) - 'workspace_id' ORDER BY lower(r.name),r.id)
    FROM public.workspace_custom_roles r WHERE r.workspace_id=target
  ),'[]') ELSE '[]' END,'grants',CASE WHEN owner THEN coalesce((
    SELECT jsonb_agg(to_jsonb(g) - 'workspace_id' ORDER BY g.role_id,g.account_id)
    FROM public.workspace_custom_role_grants g WHERE g.workspace_id=target
  ),'[]') ELSE '[]' END,'events',CASE WHEN owner THEN coalesce((
    SELECT jsonb_agg(to_jsonb(e)-'workspace_id' ORDER BY e.occurred_at DESC) FROM (
      SELECT * FROM public.workspace_scoped_role_events event
      WHERE event.workspace_id=target ORDER BY event.occurred_at DESC,event.id DESC LIMIT 50
    ) e
  ),'[]') ELSE '[]' END);
END $$;

CREATE FUNCTION check_scoped_role_command(target uuid,session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Current platform owner required';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspaces w WHERE w.id=target AND w.active FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Workspace unavailable'; END IF;
END $$;

CREATE FUNCTION check_scoped_role_revision(expected integer,current_revision integer) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF expected IS NULL OR expected<0 OR expected<>coalesce(current_revision,0) OR current_revision>=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Workspace role changed';
  END IF;
END $$;

CREATE FUNCTION save_workspace_super_admin(target uuid,session_digest text,account uuid,expected integer,expiry timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM public.check_scoped_role_command(target,session_digest);
  IF account=public.app_user_id() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Self delegation denied'; END IF;
  IF expiry IS NOT NULL AND (NOT isfinite(expiry) OR expiry<=clock_timestamp() OR expiry>clock_timestamp()+interval '90 days') THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid role expiry';
  END IF;
  IF NOT EXISTS(SELECT FROM public.identities i WHERE i.id=account AND (expiry IS NULL OR i.enabled)) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Account unavailable';
  END IF;
  SELECT g.revision INTO current_revision FROM public.workspace_super_admin_grants g
    WHERE (g.workspace_id,g.account_id)=(target,account);
  PERFORM public.check_scoped_role_revision(expected,coalesce(current_revision,0));
  INSERT INTO public.workspace_super_admin_grants VALUES(target,account,expiry,expected+1)
    ON CONFLICT(workspace_id,account_id) DO UPDATE SET expires_at=excluded.expires_at,revision=excluded.revision;
  INSERT INTO public.workspace_scoped_role_events(workspace_id,actor_id,command,subject_id,revision,state)
    VALUES(target,public.app_user_id(),'super_admin',account,expected+1,jsonb_build_object('expires_at',expiry));
  RETURN expected+1;
END $$;

CREATE FUNCTION save_workspace_custom_role(target uuid,session_digest text,role uuid,expected integer,
  label text,rights text[],enabled boolean) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM public.check_scoped_role_command(target,session_digest);
  IF label IS NULL OR length(btrim(label)) NOT BETWEEN 1 AND 80 OR enabled IS NULL
    OR rights IS NULL OR cardinality(rights) NOT BETWEEN 1 AND 9
    OR cardinality(rights)<>(SELECT count(DISTINCT value) FROM unnest(rights) value)
    OR NOT rights <@ ARRAY['membership.audit','modules.calendar','modules.chat','modules.finance','modules.meetings',
        'modules.notes','modules.projects','modules.storage','modules.tasks']::text[] THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid custom role';
  END IF;
  SELECT r.revision INTO current_revision FROM public.workspace_custom_roles r WHERE (r.workspace_id,r.id)=(target,role);
  PERFORM public.check_scoped_role_revision(expected,coalesce(current_revision,0));
  INSERT INTO public.workspace_custom_roles VALUES(target,role,btrim(label),rights,enabled,expected+1)
    ON CONFLICT(workspace_id,id) DO UPDATE SET name=excluded.name,capabilities=excluded.capabilities,
      active=excluded.active,revision=excluded.revision;
  IF NOT enabled THEN
    UPDATE public.workspace_custom_role_grants g SET expires_at=NULL,revision=g.revision+1
    WHERE (g.workspace_id,g.role_id)=(target,role) AND g.expires_at IS NOT NULL;
  END IF;
  INSERT INTO public.workspace_scoped_role_events(workspace_id,actor_id,command,subject_id,revision,state)
    VALUES(target,public.app_user_id(),'custom_role',role,expected+1,jsonb_build_object('active',enabled,'capabilities',rights));
  RETURN expected+1;
END $$;

CREATE FUNCTION save_workspace_custom_role_grant(target uuid,session_digest text,role uuid,account uuid,
  expected integer,expiry timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM public.check_scoped_role_command(target,session_digest);
  IF account=public.app_user_id() THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Self delegation denied'; END IF;
  IF expiry IS NOT NULL AND (NOT isfinite(expiry) OR expiry<=clock_timestamp() OR expiry>clock_timestamp()+interval '90 days') THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid role expiry';
  END IF;
  IF NOT EXISTS(SELECT FROM public.workspace_custom_roles r WHERE (r.workspace_id,r.id)=(target,role) AND (expiry IS NULL OR r.active))
    OR NOT EXISTS(SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE (m.workspace_id,m.user_id)=(target,account) AND (expiry IS NULL OR (m.active AND m.revoked_at IS NULL AND i.enabled))) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Active role or member unavailable';
  END IF;
  SELECT g.revision INTO current_revision FROM public.workspace_custom_role_grants g
    WHERE (g.workspace_id,g.role_id,g.account_id)=(target,role,account);
  PERFORM public.check_scoped_role_revision(expected,coalesce(current_revision,0));
  INSERT INTO public.workspace_custom_role_grants VALUES(target,role,account,expiry,expected+1)
    ON CONFLICT(workspace_id,role_id,account_id) DO UPDATE SET expires_at=excluded.expires_at,revision=excluded.revision;
  INSERT INTO public.workspace_scoped_role_events(workspace_id,actor_id,command,subject_id,role_id,revision,state)
    VALUES(target,public.app_user_id(),'custom_grant',account,role,expected+1,jsonb_build_object('expires_at',expiry));
  RETURN expected+1;
END $$;

REVOKE ALL ON FUNCTION can_manage_delegated_workspace_roles(uuid,text),active_workspace_custom_capabilities(uuid),
  list_my_super_admin_workspaces(),read_scoped_workspace_roles(uuid,text),check_scoped_role_command(uuid,text),
  check_scoped_role_revision(integer,integer),save_workspace_super_admin(uuid,text,uuid,integer,timestamptz),
  save_workspace_custom_role(uuid,text,uuid,integer,text,text[],boolean),
  save_workspace_custom_role_grant(uuid,text,uuid,uuid,integer,timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_my_super_admin_workspaces(),read_scoped_workspace_roles(uuid,text),
  save_workspace_super_admin(uuid,text,uuid,integer,timestamptz),save_workspace_custom_role(uuid,text,uuid,integer,text,text[],boolean),
  save_workspace_custom_role_grant(uuid,text,uuid,uuid,integer,timestamptz) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION read_workspace_admin_role(session_digest text,target_workspace uuid,target_account uuid)
RETURNS TABLE(role text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target_workspace::text,5321));
  IF public.can_manage_delegated_workspace_roles(target_workspace,session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace role access denied';
  END IF;
  RETURN QUERY SELECT * FROM public.workspace_admin_role_state(target_workspace,target_account);
  PERFORM public.require_workspace_module_mfa(session_digest);
END $$;

CREATE OR REPLACE FUNCTION change_workspace_admin_role(
  session_digest text,target_workspace uuid,target_account uuid,expected_revision integer,next_role text,request_key uuid
) RETURNS TABLE(role text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_state record;
        receipt public.workspace_admin_role_events%ROWTYPE;
        affected integer;
BEGIN
  IF target_workspace IS NULL OR target_account IS NULL OR expected_revision IS NULL OR
    expected_revision<0 OR next_role IS NULL OR next_role NOT IN ('admin','user') OR request_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace role change';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||request_key::text,8273));
  PERFORM pg_advisory_xact_lock(hashtextextended(target_workspace::text,5321));
  IF public.can_manage_delegated_workspace_roles(target_workspace,session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace role change denied';
  END IF;
  SELECT * INTO current_state FROM public.workspace_admin_role_state(target_workspace,target_account);
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT e.* INTO receipt FROM public.workspace_admin_role_events e
    WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF ROW(receipt.workspace_id,receipt.account_id,receipt.revision-1,receipt.role) IS DISTINCT FROM
      ROW(target_workspace,target_account,expected_revision,next_role) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace role request key is already in use';
    END IF;
    RETURN QUERY SELECT receipt.role,receipt.revision;
    RETURN;
  END IF;
  IF expected_revision<>current_state.revision OR current_state.revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace role changed';
  END IF;
  IF next_role=current_state.role THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace role already has that state';
  END IF;

  IF next_role='admin' THEN
    INSERT INTO public.workspace_admin_roles(workspace_id,user_id) VALUES(target_workspace,target_account)
      ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.workspace_admin_roles a WHERE a.workspace_id=target_workspace AND a.user_id=target_account;
  END IF;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace role changed'; END IF;
  INSERT INTO public.workspace_admin_role_events(workspace_id,account_id,revision,actor_id,request_id,previous_role,role)
    VALUES(target_workspace,target_account,current_state.revision+1,actor,request_key,current_state.role,next_role);
  RETURN QUERY SELECT next_role,current_state.revision+1;
END $$;


GRANT EXECUTE ON FUNCTION active_workspace_custom_capabilities(uuid) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION can_read_workspace_membership_audit(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND (
    EXISTS(SELECT FROM public.workspace_membership_audit_readers r
      WHERE (r.workspace_id,r.user_id)=(target,public.app_user_id())
        AND (r.expires_at IS NULL OR r.expires_at>statement_timestamp()))
    OR 'membership.audit' IN (SELECT public.active_workspace_custom_capabilities(target))
  )
$$;

CREATE FUNCTION manageable_workspace_modules(target uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT d.module FROM public.workspace_module_delegations d
  WHERE (d.workspace_id,d.user_id)=(target,public.app_user_id())
    AND (d.expires_at IS NULL OR d.expires_at>statement_timestamp())
  UNION
  SELECT substr(capability,9) FROM public.active_workspace_custom_capabilities(target) capability
  WHERE capability LIKE 'modules.%'
$$;
REVOKE ALL ON FUNCTION manageable_workspace_modules(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION manageable_workspace_modules(uuid) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION can_manage_workspace_modules(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT public.permitted_workspace(target) AND EXISTS(SELECT FROM public.manageable_workspace_modules(target))
$$;

CREATE OR REPLACE FUNCTION read_workspace_module_settings(target uuid,session_digest text)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_manage_workspace_modules(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN QUERY SELECT d.module,m.module IS NOT NULL,coalesce(c.revision,0),public.workspace_module_can_enable(target,d.module)
    FROM public.manageable_workspace_modules(target) d(module)
    LEFT JOIN public.workspace_modules m ON m.workspace_id=target AND m.module=d.module
    LEFT JOIN LATERAL (
      SELECT h.revision FROM public.workspace_module_changes h
      WHERE h.workspace_id=target AND h.module=d.module ORDER BY h.revision DESC LIMIT 1
    ) c ON true ORDER BY d.module;
END $$;
CREATE OR REPLACE FUNCTION change_workspace_module(target uuid, session_digest text, feature text,
  next_enabled boolean, expected_revision integer)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_module_changes%ROWTYPE;
        current_revision integer;
        current_enabled boolean;
        available boolean;
BEGIN
  IF feature IS NULL OR feature NOT IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks') OR next_enabled IS NULL
     OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace module change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=actor AND d.module=feature
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND AND ('modules.'||feature) NOT IN (SELECT public.active_workspace_custom_capabilities(target)) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT EXISTS (SELECT FROM public.workspace_modules m
    WHERE m.workspace_id=target AND m.module=feature) INTO current_enabled;
  SELECT * INTO previous FROM public.workspace_module_changes h
    WHERE h.workspace_id=target AND h.module=feature ORDER BY h.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  available := public.workspace_module_can_enable(target,feature);
  IF current_enabled=next_enabled AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND previous.actor_id=actor AND previous.enabled=next_enabled
  )) THEN
    RETURN QUERY SELECT feature,current_enabled,current_revision,available;
    RETURN;
  END IF;
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace module revision changed';
  END IF;
  IF next_enabled AND NOT available THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace module dependency unavailable';
  END IF;
  IF next_enabled THEN
    INSERT INTO public.workspace_modules(workspace_id,module) VALUES(target,feature);
  ELSE
    DELETE FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module=feature;
  END IF;
  INSERT INTO public.workspace_module_changes(workspace_id,module,revision,actor_id,enabled)
    VALUES(target,feature,current_revision+1,actor,next_enabled);
  RETURN QUERY SELECT feature,next_enabled,current_revision+1,available;
END $$;
