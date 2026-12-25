CREATE TABLE workspace_operation_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  operation_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision BETWEEN 1 AND 3),
  kind text NOT NULL CHECK(kind IN ('export','restore','decommission')),
  state text NOT NULL CHECK(state IN ('requested','approved','rejected','completed','failed')),
  workspace_revision integer NOT NULL,
  actor_id uuid REFERENCES identities,
  reporter_role name,
  evidence_id uuid,
  integrity_digest text CHECK(integrity_digest ~ '^[0-9a-f]{64}$'),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,operation_id,revision),
  FOREIGN KEY(workspace_id,evidence_id) REFERENCES platform_recovery_events,
  CHECK ((revision<3)=(actor_id IS NOT NULL) AND (revision=3)=(reporter_role IS NOT NULL))
);
ALTER TABLE workspace_operation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_operation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_workspace_operations ON workspace_operation_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_workspace_operations ON workspace_operation_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE TABLE workspace_operation_reviewers (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  reader_id uuid NOT NULL REFERENCES identities,
  granted_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK(isfinite(expires_at)),
  PRIMARY KEY(workspace_id,reader_id)
);
ALTER TABLE workspace_operation_reviewers ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_operation_reviewers FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_workspace_operation_reviewers ON workspace_operation_reviewers TO CURRENT_USER USING(true);

CREATE FUNCTION can_review_workspace_operation(target uuid) RETURNS boolean
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(
    SELECT FROM public.workspace_operation_reviewers g JOIN public.identities i ON i.id=g.reader_id AND i.enabled
    WHERE (g.workspace_id,g.reader_id)=(target,public.app_user_id()) AND g.expires_at>clock_timestamp() FOR SHARE OF g,i
  )
$$;

CREATE FUNCTION list_workspace_operations(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE can_request boolean;
DECLARE can_review boolean;
BEGIN
  can_review := public.can_review_workspace_operation(target);
  can_request := public.platform_owner_can_manage(session_digest) AND EXISTS(
    SELECT FROM public.platform_workspace_operators g
    WHERE (g.workspace_id,g.operator_id)=(target,public.app_user_id()) AND g.expires_at>statement_timestamp()
  );
  IF NOT can_review AND NOT can_request THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN jsonb_build_object('can_review',can_review,'can_request',can_request,'items',coalesce((
    SELECT jsonb_agg(to_jsonb(e)-'workspace_id'-'reporter_role' ORDER BY e.occurred_at DESC)
    FROM (SELECT latest.*,initial.actor_id AS requested_by FROM (
      SELECT DISTINCT ON (l.operation_id) l.* FROM public.workspace_operation_events l
      WHERE l.workspace_id=target ORDER BY l.operation_id,l.revision DESC
    ) latest JOIN public.workspace_operation_events initial
      ON (initial.workspace_id,initial.operation_id,initial.revision)=(target,latest.operation_id,1)
    ORDER BY latest.occurred_at DESC LIMIT 50) e
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION request_workspace_operation(target uuid,session_digest text,operation uuid,
  operation_kind text, evidence uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
DECLARE current_workspace public.workspaces%ROWTYPE;
DECLARE prior public.workspace_operation_events%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_operator(target,session_digest);
  SELECT e.* INTO prior FROM public.workspace_operation_events e
    WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,1);
  IF FOUND THEN
    IF ROW(prior.kind,prior.actor_id,prior.evidence_id) IS DISTINCT FROM ROW(operation_kind,actor,evidence) THEN
      RAISE EXCEPTION USING ERRCODE='PT409';
    END IF;
    RETURN operation;
  END IF;
  IF operation_kind IS NULL OR operation_kind NOT IN ('export','restore','decommission')
     OR (operation_kind='restore')<>(evidence IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT400';
  END IF;
  SELECT w.* INTO current_workspace FROM public.workspaces w WHERE w.id=target FOR SHARE;
  IF current_workspace.lifecycle NOT IN ('active','suspended','archived')
    OR (operation_kind='restore' AND current_workspace.lifecycle='active')
    OR (operation_kind='decommission' AND current_workspace.lifecycle<>'suspended') THEN
    RAISE EXCEPTION USING ERRCODE='PT422';
  END IF;
  IF evidence IS NOT NULL AND NOT EXISTS(SELECT FROM public.platform_recovery_events e
    WHERE (e.workspace_id,e.id)=(target,evidence) AND e.kind='restore_preflight' AND e.outcome='passed'
      AND e.objects_checked AND e.occurred_at>clock_timestamp()-interval '24 hours'
      AND EXISTS(SELECT FROM public.workspace_operation_integrity i WHERE (i.workspace_id,i.id,i.kind)=(target,evidence,'restore_preflight'))) THEN
    RAISE EXCEPTION USING ERRCODE='PT422';
  END IF;
  IF EXISTS(SELECT FROM public.workspace_operation_events e WHERE e.workspace_id=target AND e.revision=1
    AND e.occurred_at>clock_timestamp()-interval '24 hours' AND NOT EXISTS(
      SELECT FROM public.workspace_operation_events result WHERE (result.workspace_id,result.operation_id)=(target,e.operation_id)
        AND result.state IN ('rejected','completed','failed')
    )) THEN RAISE EXCEPTION USING ERRCODE='PT409'; END IF;
  INSERT INTO public.workspace_operation_events(workspace_id,operation_id,revision,kind,state,workspace_revision,actor_id,evidence_id)
    VALUES(target,operation,1,operation_kind,'requested',current_workspace.lifecycle_revision,actor,evidence);
  RETURN operation;
END $$;

CREATE FUNCTION review_workspace_operation(target uuid,session_digest text,operation uuid,approved boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
DECLARE initial public.workspace_operation_events%ROWTYPE;
DECLARE decision text := CASE WHEN approved THEN 'approved' ELSE 'rejected' END;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  IF NOT public.can_review_workspace_operation(target) THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  SELECT e.* INTO initial FROM public.workspace_operation_events e
    WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,1);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404'; END IF;
  IF initial.actor_id=actor THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  IF EXISTS(SELECT FROM public.workspace_operation_events e
    WHERE (e.workspace_id,e.operation_id,e.revision,e.actor_id,e.state)=(target,operation,2,actor,decision)) THEN
    RETURN operation;
  END IF;
  IF initial.occurred_at<=clock_timestamp()-interval '24 hours' OR NOT EXISTS(
    SELECT FROM public.workspaces w WHERE (w.id,w.lifecycle_revision)=(target,initial.workspace_revision)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT409'; END IF;
  INSERT INTO public.workspace_operation_events(workspace_id,operation_id,revision,kind,state,workspace_revision,actor_id,evidence_id)
    VALUES(target,operation,2,initial.kind,decision,initial.workspace_revision,actor,initial.evidence_id)
    ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409'; END IF;
  RETURN operation;
END $$;

CREATE FUNCTION authorized_workspace_operation(target uuid,operation uuid) RETURNS workspace_operation_events
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE initial public.workspace_operation_events%ROWTYPE;
DECLARE approval public.workspace_operation_events%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.platform_recovery_reporters g
    WHERE (g.workspace_id,g.reporter_role)=(target,session_user) AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  SELECT e.* INTO initial FROM public.workspace_operation_events e WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,1);
  SELECT e.* INTO approval FROM public.workspace_operation_events e WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,2);
  IF approval.state IS DISTINCT FROM 'approved' OR initial.occurred_at<=clock_timestamp()-interval '24 hours' THEN
    RAISE EXCEPTION USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.platform_workspace_operators g JOIN public.platform_owner_seat s ON g.operator_id=s.owner_id
    JOIN public.identities i ON i.id=g.operator_id AND i.enabled
    WHERE (g.workspace_id,g.operator_id)=(target,initial.actor_id) AND g.expires_at>clock_timestamp() FOR SHARE OF g,s,i;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.workspace_operation_reviewers g JOIN public.identities i ON i.id=g.reader_id AND i.enabled
    WHERE (g.workspace_id,g.reader_id)=(target,approval.actor_id) AND g.expires_at>clock_timestamp() FOR SHARE OF g,i;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT FROM public.workspaces w WHERE (w.id,w.lifecycle_revision)=(target,initial.workspace_revision)) THEN
    RAISE EXCEPTION USING ERRCODE='PT409';
  END IF;
  RETURN initial;
END $$;

CREATE TABLE workspace_operation_integrity (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('export','restore_preflight')),
  reporter_role name NOT NULL,
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  PRIMARY KEY(workspace_id,id,kind)
);
ALTER TABLE workspace_operation_integrity ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_operation_integrity FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_workspace_operation_integrity ON workspace_operation_integrity TO CURRENT_USER USING(true);

CREATE FUNCTION register_workspace_restore_evidence(target uuid,event_key uuid,event_outcome text,
  event_time timestamptz,backup_time timestamptz,checked_objects boolean,evidence_digest text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF evidence_digest IS NULL OR evidence_digest !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION USING ERRCODE='PT400'; END IF;
  PERFORM public.record_platform_recovery_event(target,event_key,'restore_preflight',event_outcome,event_time,backup_time,checked_objects);
  INSERT INTO public.workspace_operation_integrity VALUES(target,event_key,'restore_preflight',session_user,evidence_digest)
    ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.workspace_operation_integrity i
    WHERE (i.workspace_id,i.id,i.kind,i.reporter_role,i.digest)=(target,event_key,'restore_preflight',session_user,evidence_digest))
  THEN RAISE EXCEPTION USING ERRCODE='PT409'; END IF;
  RETURN event_key;
END $$;

CREATE FUNCTION complete_workspace_operation(target uuid,operation uuid,succeeded boolean,proof text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE initial public.workspace_operation_events%ROWTYPE;
DECLARE receipt public.workspace_operation_events%ROWTYPE;
DECLARE workspace_row public.workspaces%ROWTYPE;
DECLARE outcome text := CASE WHEN succeeded THEN 'completed' ELSE 'failed' END;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.platform_recovery_reporters g
    WHERE (g.workspace_id,g.reporter_role)=(target,session_user) AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  SELECT e.* INTO receipt FROM public.workspace_operation_events e
    WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,3);
  IF FOUND THEN
    IF ROW(receipt.reporter_role,receipt.state,receipt.integrity_digest) IS DISTINCT FROM ROW(session_user,outcome,proof) THEN
      RAISE EXCEPTION USING ERRCODE='PT409';
    END IF;
    RETURN operation;
  END IF;
  initial := public.authorized_workspace_operation(target,operation);
  SELECT w.* INTO workspace_row FROM public.workspaces w WHERE w.id=target FOR UPDATE;
  IF workspace_row.lifecycle_revision<>initial.workspace_revision THEN RAISE EXCEPTION USING ERRCODE='PT409'; END IF;
  IF succeeded IS NULL OR (succeeded AND initial.kind<>'decommission')<>(proof IS NOT NULL)
     OR (proof IS NOT NULL AND proof !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION USING ERRCODE='PT400';
  END IF;
  IF succeeded AND initial.kind IN ('export','restore') AND NOT EXISTS(
    SELECT FROM public.workspace_operation_integrity i WHERE (i.workspace_id,i.id,i.kind,i.reporter_role,i.digest)=(
      target,CASE WHEN initial.kind='export' THEN operation ELSE initial.evidence_id END,
      CASE WHEN initial.kind='export' THEN 'export' ELSE 'restore_preflight' END,session_user,proof
    )
  ) THEN RAISE EXCEPTION USING ERRCODE='PT422'; END IF;
  IF succeeded AND initial.kind='restore' AND NOT EXISTS(
    SELECT FROM public.platform_recovery_events e WHERE (e.workspace_id,e.id,e.reporter_role)=(target,initial.evidence_id,session_user)
      AND e.kind='restore_preflight' AND e.outcome='passed' AND e.objects_checked
      AND e.occurred_at>clock_timestamp()-interval '24 hours'
  ) THEN RAISE EXCEPTION USING ERRCODE='PT422'; END IF;
  IF succeeded AND initial.kind='decommission' THEN
    UPDATE public.workspaces w SET lifecycle='archived' WHERE w.id=target RETURNING w.* INTO workspace_row;
    INSERT INTO public.workspace_lifecycle_events(workspace_id,revision,actor_id,previous_name,previous_state,name,state)
      VALUES(target,workspace_row.lifecycle_revision,initial.actor_id,workspace_row.name,'suspended',workspace_row.name,'archived');
  END IF;
  INSERT INTO public.workspace_operation_events(
    workspace_id,operation_id,revision,kind,state,workspace_revision,reporter_role,evidence_id,integrity_digest
  ) VALUES(target,operation,3,initial.kind,outcome,workspace_row.lifecycle_revision,session_user,initial.evidence_id,proof);
  RETURN operation;
END $$;

REVOKE ALL ON FUNCTION can_review_workspace_operation(uuid),list_workspace_operations(uuid,text),
  request_workspace_operation(uuid,text,uuid,text,uuid),review_workspace_operation(uuid,text,uuid,boolean),
  complete_workspace_operation(uuid,uuid,boolean,text),authorized_workspace_operation(uuid,uuid),
  register_workspace_restore_evidence(uuid,uuid,text,timestamptz,timestamptz,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_workspace_operations(uuid,text),request_workspace_operation(uuid,text,uuid,text,uuid),
  review_workspace_operation(uuid,text,uuid,boolean) TO dashboard_runtime;
GRANT EXECUTE ON FUNCTION complete_workspace_operation(uuid,uuid,boolean,text),
  register_workspace_restore_evidence(uuid,uuid,text,timestamptz,timestamptz,boolean,text) TO dashboard_recovery_reporter;
