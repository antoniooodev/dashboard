CREATE TABLE workspace_admin_role_events (
  workspace_id uuid NOT NULL,
  account_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  request_id uuid NOT NULL,
  previous_role text NOT NULL CHECK (previous_role IN ('admin','user')),
  role text NOT NULL CHECK (role IN ('admin','user') AND role<>previous_role),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,account_id,revision),
  UNIQUE (actor_id,request_id),
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships,
  CHECK (actor_id<>account_id)
);

ALTER TABLE workspace_admin_role_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_admin_role_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_workspace_admin_role_events ON workspace_admin_role_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_workspace_admin_role_events ON workspace_admin_role_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION workspace_admin_role_state(target_workspace uuid,target_account uuid)
RETURNS TABLE(role text,revision integer)
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF target_account=public.app_user_id() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Changing your own workspace role is unavailable';
  END IF;
  PERFORM 1 FROM public.workspaces w
  JOIN public.memberships m ON m.workspace_id=w.id
  JOIN public.identities i ON i.id=m.user_id
  WHERE w.id=target_workspace AND w.active AND m.user_id=target_account
    AND m.active AND m.revoked_at IS NULL AND i.enabled FOR SHARE OF w,m,i;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Active workspace membership unavailable'; END IF;
  RETURN QUERY SELECT CASE WHEN EXISTS (
    SELECT FROM public.workspace_admin_roles a WHERE a.workspace_id=target_workspace AND a.user_id=target_account
  ) THEN 'admin' ELSE 'user' END,
    coalesce((SELECT max(e.revision) FROM public.workspace_admin_role_events e
      WHERE e.workspace_id=target_workspace AND e.account_id=target_account),0);
END $$;

CREATE FUNCTION read_workspace_admin_role(session_digest text,target_workspace uuid,target_account uuid)
RETURNS TABLE(role text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace role access denied';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target_workspace::text,5321));
  RETURN QUERY SELECT * FROM public.workspace_admin_role_state(target_workspace,target_account);
  PERFORM public.require_workspace_module_mfa(session_digest);
END $$;

CREATE FUNCTION change_workspace_admin_role(
  session_digest text,target_workspace uuid,target_account uuid,expected_revision integer,next_role text,request_key uuid
) RETURNS TABLE(role text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_state record;
        receipt public.workspace_admin_role_events%ROWTYPE;
        affected integer;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace role change denied';
  END IF;
  IF target_workspace IS NULL OR target_account IS NULL OR expected_revision IS NULL OR
    expected_revision<0 OR next_role IS NULL OR next_role NOT IN ('admin','user') OR request_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace role change';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||request_key::text,8273));
  PERFORM pg_advisory_xact_lock(hashtextextended(target_workspace::text,5321));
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

REVOKE ALL ON FUNCTION workspace_admin_role_state(uuid,uuid),read_workspace_admin_role(text,uuid,uuid),
  change_workspace_admin_role(text,uuid,uuid,integer,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_admin_role(text,uuid,uuid),
  change_workspace_admin_role(text,uuid,uuid,integer,text,uuid) TO dashboard_runtime;
