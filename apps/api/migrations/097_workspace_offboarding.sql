CREATE TABLE workspace_offboarding_delegations (
  workspace_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  member_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,operator_id,member_id),
  FOREIGN KEY (workspace_id,operator_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships,
  CHECK (operator_id<>member_id)
);

CREATE TABLE workspace_offboarding_events (
  workspace_id uuid NOT NULL,
  member_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>1),
  actor_id uuid NOT NULL,
  successor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  resources jsonb NOT NULL CHECK (jsonb_typeof(resources)='array'),
  counts jsonb NOT NULL CHECK (jsonb_typeof(counts)='object'),
  transaction_id xid8 NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,member_id),
  UNIQUE (workspace_id,actor_id,request_id),
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,successor_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,member_id,revision) REFERENCES workspace_membership_status_events DEFERRABLE INITIALLY DEFERRED,
  CHECK (member_id<>successor_id AND member_id<>actor_id AND successor_id<>actor_id)
);

ALTER TABLE workspace_offboarding_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_offboarding_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_offboarding_delegations ON workspace_offboarding_delegations TO CURRENT_USER USING (true);
ALTER TABLE workspace_offboarding_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_offboarding_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_offboarding_events ON workspace_offboarding_events FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_offboarding_events ON workspace_offboarding_events FOR INSERT TO CURRENT_USER WITH CHECK (true);

-- The command owner can inspect in-scope obligations even when their module is disabled.
-- The transfer command still requires every affected module to be enabled.
DO $$
BEGIN
  EXECUTE format('ALTER POLICY project_module ON projects USING (
    workspace_module_enabled(workspace_id,''projects'') OR (pg_has_role(current_user,%L,''USAGE'') AND permitted_workspace(workspace_id)))',current_user);
  EXECUTE format('ALTER POLICY task_module ON tasks USING (
    workspace_module_enabled(workspace_id,''tasks'') OR (pg_has_role(current_user,%L,''USAGE'') AND shared AND permitted_workspace(workspace_id)))',current_user);
  EXECUTE format('ALTER POLICY calendar_context ON calendar_events USING (permitted_workspace(workspace_id)
    AND (workspace_module_enabled(workspace_id,''calendar'') OR (pg_has_role(current_user,%L,''USAGE'') AND NOT personal)))',current_user);
END $$;

CREATE POLICY offboarding_project_transfer ON projects FOR UPDATE TO CURRENT_USER
  USING (permitted_workspace(workspace_id)) WITH CHECK (permitted_workspace(workspace_id));
CREATE POLICY offboarding_shared_tasks ON tasks TO CURRENT_USER
  USING (shared AND permitted_workspace(workspace_id)) WITH CHECK (shared AND permitted_workspace(workspace_id));
CREATE POLICY offboarding_project_members ON project_members FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_project_delegates ON project_delegates FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_remove_project_delegates ON project_delegates FOR DELETE TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_project_team_revisions ON project_team_events FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_project_team_history ON project_team_events FOR INSERT TO CURRENT_USER
  WITH CHECK (permitted_workspace(workspace_id) AND actor_id=app_user_id());
CREATE POLICY offboarding_company_events ON calendar_events TO CURRENT_USER
  USING (NOT personal AND permitted_workspace(workspace_id)) WITH CHECK (NOT personal AND permitted_workspace(workspace_id));
CREATE POLICY offboarding_company_folders ON storage_folders TO CURRENT_USER
  USING (scope IN ('workspace','project') AND permitted_workspace(workspace_id))
  WITH CHECK (scope IN ('workspace','project') AND permitted_workspace(workspace_id));
CREATE POLICY offboarding_folder_history ON storage_folder_events FOR INSERT TO CURRENT_USER
  WITH CHECK (permitted_workspace(workspace_id) AND actor_id=app_user_id());
CREATE POLICY offboarding_pending_approvals ON finance_expense_claims FOR SELECT TO CURRENT_USER
  USING (status IN ('submitted','approved') AND permitted_workspace(workspace_id));

CREATE FUNCTION can_prepare_workspace_offboarding(target uuid, member uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.can_change_membership_status(target,member) IS TRUE
    AND EXISTS (SELECT FROM public.workspace_offboarding_delegations d
      WHERE d.workspace_id=target AND d.operator_id=public.app_user_id() AND d.member_id=member
        AND d.expires_at>clock_timestamp())
    AND EXISTS (SELECT FROM public.workspace_member_directory_readers d
      WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
        AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()))
    AND EXISTS (SELECT FROM public.workspace_membership_lifecycle_grants d
      WHERE d.workspace_id=target AND d.operator_id=public.app_user_id() AND d.member_id=member
        AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()));
$$;

CREATE FUNCTION require_workspace_offboarding(target uuid, member uuid, session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.workspace_offboarding_delegations d
    JOIN public.workspace_membership_lifecycle_grants g USING (workspace_id,operator_id,member_id)
    JOIN public.workspace_member_directory_readers r ON r.workspace_id=d.workspace_id AND r.user_id=d.operator_id
    WHERE d.workspace_id=target AND d.operator_id=public.app_user_id() AND d.member_id=member
    FOR SHARE OF d,g,r;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace offboarding denied'; END IF;
  IF public.can_prepare_workspace_offboarding(target,member) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace offboarding denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
END $$;

CREATE FUNCTION workspace_offboarding_resources(target uuid, member uuid)
RETURNS TABLE(kind text,id uuid,revision integer,project_id uuid)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT 'project',p.id,p.details_version,p.id
    FROM public.projects p WHERE p.workspace_id=target AND p.lead_id=member
  UNION ALL
  SELECT 'task',t.id,t.version,t.project_id
    FROM public.tasks t WHERE t.workspace_id=target AND t.shared AND t.assignee_id=member
      AND t.completed_at IS NULL AND t.uncompleted_status<>'cancelled'
  UNION ALL
  SELECT 'event',e.id,e.revision,e.project_id
    FROM public.calendar_events e WHERE e.workspace_id=target AND NOT e.personal
      AND e.organizer_id=member AND NOT e.cancelled
      AND (CASE WHEN e.ends_at IS NOT NULL THEN e.ends_at>statement_timestamp()
        ELSE coalesce(e.event_last_day,e.event_day)>=
        (statement_timestamp() AT TIME ZONE coalesce((SELECT s.timezone FROM public.workspace_timezone_settings s
          WHERE s.workspace_id=target),'UTC'))::date END)
  UNION ALL
  SELECT 'folder',f.id,f.revision,f.project_id
    FROM public.storage_folders f WHERE f.workspace_id=target AND f.owner_id=member AND f.scope IN ('workspace','project');
$$;

CREATE FUNCTION workspace_offboarding_finance_pending(target uuid, member uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.finance_expense_claims c
    LEFT JOIN public.finance_workflow_policies p ON p.workspace_id=c.workspace_id
    WHERE c.workspace_id=target AND c.approver_id=member
      AND (c.status='submitted' OR (c.status='approved' AND p.allow_reimbursement)));
$$;

CREATE FUNCTION workspace_offboarding_snapshot(target uuid, member uuid, successor uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE membership_revision integer; blockers text[] := ARRAY[]::text[];
        resources jsonb; counts jsonb; snapshot jsonb;
BEGIN
  SELECT m.status_revision INTO membership_revision FROM public.memberships m
    WHERE m.workspace_id=target AND m.user_id=member AND m.revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Membership offboarding state changed'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('kind',r.kind,'id',r.id,'revision',r.revision) ORDER BY r.kind,r.id),'[]'),
    jsonb_build_object('projects',count(*) FILTER(WHERE r.kind='project'),'tasks',count(*) FILTER(WHERE r.kind='task'),
      'events',count(*) FILTER(WHERE r.kind='event'),'folders',count(*) FILTER(WHERE r.kind='folder'))
    INTO resources,counts FROM public.workspace_offboarding_resources(target,member) r;
  IF EXISTS (SELECT FROM public.workspace_offboarding_resources(target,member) r
    WHERE NOT CASE r.kind WHEN 'project' THEN public.workspace_module_enabled(target,'projects')
      WHEN 'task' THEN public.workspace_module_enabled(target,'tasks') WHEN 'event' THEN public.workspace_module_enabled(target,'calendar')
      WHEN 'folder' THEN public.storage_enabled(target) AND (r.project_id IS NULL OR public.workspace_module_enabled(target,'projects')) END) THEN
    blockers := array_append(blockers,'modules_unavailable');
  END IF;
  IF public.workspace_offboarding_finance_pending(target,member) THEN
    blockers := array_append(blockers,'finance_approvals');
  END IF;
  IF successor IS NOT NULL THEN
    IF successor IN (member,public.app_user_id()) OR NOT EXISTS (
      SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE m.workspace_id=target AND m.user_id=successor AND m.active AND i.enabled
    ) THEN
      blockers := array_append(blockers,'successor_unavailable');
    ELSE
      IF EXISTS (SELECT FROM public.workspace_offboarding_resources(target,member) r
        WHERE r.project_id IS NOT NULL AND NOT EXISTS (SELECT FROM public.project_members p
          WHERE p.workspace_id=target AND p.project_id=r.project_id AND p.user_id=successor)) THEN
        blockers := array_append(blockers,'project_membership');
      END IF;
      IF public.workspace_module_enabled(target,'calendar') AND EXISTS (
        SELECT FROM public.workspace_offboarding_resources(target,member) r
        JOIN public.calendar_events e ON e.workspace_id=target AND e.id=r.id WHERE r.kind='event'
        AND NOT EXISTS (SELECT FROM public.calendar_invitations i
          WHERE i.workspace_id=target AND i.event_id=r.id AND i.user_id=successor
            AND (i.answered_schedule<>e.schedule_revision OR i.response<>'declined'))) THEN
        blockers := array_append(blockers,'calendar_participation');
      END IF;
      IF EXISTS (SELECT FROM public.workspace_offboarding_resources(target,member) r
        JOIN public.projects p ON p.workspace_id=target AND p.id=r.project_id WHERE r.kind='event'
        AND p.lead_id IS DISTINCT FROM member AND p.lead_id IS DISTINCT FROM successor
        AND NOT EXISTS (SELECT FROM public.project_delegates d
          WHERE d.workspace_id=target AND d.project_id=p.id AND d.user_id=successor)) THEN
        blockers := array_append(blockers,'calendar_project_manager');
      END IF;
      IF EXISTS (SELECT FROM public.workspace_offboarding_resources(target,member) r WHERE r.kind='event' AND r.project_id IS NULL)
        AND (NOT EXISTS (SELECT FROM public.workspace_calendar_publishers p WHERE p.workspace_id=target AND p.user_id=successor)
          OR NOT EXISTS (SELECT FROM public.workspace_member_directory_readers d WHERE d.workspace_id=target AND d.user_id=successor
            AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()))) THEN
        blockers := array_append(blockers,'calendar_publisher');
      END IF;
    END IF;
  END IF;
  snapshot := jsonb_build_object('revision',membership_revision,'resources',resources,'counts',counts,
    'eligible',CASE WHEN successor IS NOT NULL THEN cardinality(blockers)=0 END,'blockers',blockers);
  RETURN snapshot || jsonb_build_object('fingerprint',encode(sha256(convert_to(jsonb_build_array(
    target,member,successor,snapshot)::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION preview_workspace_offboarding(target uuid, member uuid, successor uuid, session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_offboarding(target,member,session_digest);
  RETURN public.workspace_offboarding_snapshot(target,member,successor)-'resources';
END $$;

CREATE FUNCTION require_workspace_handover_before_revocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT FROM public.workspace_offboarding_resources(OLD.workspace_id,OLD.user_id))
    OR public.workspace_offboarding_finance_pending(OLD.workspace_id,OLD.user_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Company resources must be handed over before revocation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER require_company_handover BEFORE UPDATE OF revoked_at ON memberships
FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION require_workspace_handover_before_revocation();

CREATE FUNCTION workspace_offboarding_assignment_authorized(w uuid, task uuid, previous_assignee uuid, assignee uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.workspace_offboarding_events e
    WHERE e.workspace_id=w AND e.transaction_id=pg_current_xact_id_if_assigned()
      AND e.member_id=previous_assignee AND e.successor_id=assignee AND e.actor_id=public.app_user_id()
      AND EXISTS (SELECT FROM jsonb_array_elements(e.resources) r WHERE r->>'kind'='task' AND r->>'id'=task::text));
$$;

CREATE OR REPLACE FUNCTION check_task_assignment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.shared AND (NOT NEW.shared OR OLD.project_id<>NEW.project_id) THEN
    RAISE EXCEPTION 'Shared task project is fixed' USING ERRCODE='23514';
  END IF;
  IF (OLD.shared,OLD.assignee_id) IS DISTINCT FROM (NEW.shared,NEW.assignee_id) THEN
    IF NOT OLD.shared THEN
      IF OLD.owner_id<>public.app_user_id() OR NEW.assignee_id IS DISTINCT FROM public.app_user_id() THEN
        RAISE EXCEPTION 'Private task sharing denied' USING ERRCODE='42501';
      END IF;
    ELSIF NOT public.project_manager(OLD.workspace_id,OLD.project_id) THEN
      IF NOT has_function_privilege(current_user,'public.workspace_offboarding_assignment_authorized(uuid,uuid,uuid,uuid)','EXECUTE') THEN
        RAISE EXCEPTION 'Assignment denied' USING ERRCODE='42501';
      END IF;
      IF NOT public.workspace_offboarding_assignment_authorized(OLD.workspace_id,OLD.id,OLD.assignee_id,NEW.assignee_id) THEN
        RAISE EXCEPTION 'Assignment denied' USING ERRCODE='42501';
      END IF;
    END IF;
    NEW.version := OLD.version+1;
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION transfer_workspace_project_lead(target uuid, project uuid, member uuid, successor uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE team_revision integer; was_delegate boolean;
BEGIN
  UPDATE public.projects p SET lead_id=successor,details_version=details_version+1
    WHERE p.workspace_id=target AND p.id=project AND p.lead_id=member;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Project handover state changed'; END IF;
  SELECT EXISTS (SELECT FROM public.project_delegates d WHERE d.workspace_id=target AND d.project_id=project
    AND d.user_id=successor) INTO was_delegate;
  DELETE FROM public.project_delegates d WHERE d.workspace_id=target AND d.project_id=project
    AND d.user_id IN (member,successor);
  SELECT coalesce(max(e.revision),0) INTO team_revision FROM public.project_team_events e
    WHERE e.workspace_id=target AND e.project_id=project;
  INSERT INTO public.project_team_events(workspace_id,project_id,revision,actor_id,member_id,previous_role,role)
    VALUES(target,project,team_revision+1,public.app_user_id(),member,'lead','member'),
      (target,project,team_revision+2,public.app_user_id(),successor,CASE WHEN was_delegate THEN 'delegate' ELSE 'member' END,'lead');
END $$;

CREATE FUNCTION complete_workspace_offboarding(target uuid, member uuid, successor uuid, expected_revision integer,
  expected_fingerprint text, request_key uuid, session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); receipt public.workspace_offboarding_events%ROWTYPE;
        snapshot jsonb; resource jsonb; result record;
BEGIN
  IF successor IS NULL OR expected_revision IS NULL OR expected_revision<1 OR expected_revision=2147483647
    OR expected_fingerprint IS NULL OR expected_fingerprint !~ '^[0-9a-f]{64}$' OR request_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace offboarding command';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_offboarding(target,member,session_digest);
  SELECT * INTO receipt FROM public.workspace_offboarding_events e
    WHERE e.workspace_id=target AND e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF ROW(receipt.member_id,receipt.successor_id,receipt.revision-1,receipt.fingerprint)
      IS DISTINCT FROM ROW(member,successor,expected_revision,expected_fingerprint) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace offboarding key already used';
    END IF;
    RETURN jsonb_build_object('status','revoked','revision',receipt.revision,'counts',receipt.counts);
  END IF;
  PERFORM 1 FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
    WHERE m.workspace_id=target AND m.user_id=successor AND m.active AND i.enabled FOR SHARE OF m,i;
  snapshot := public.workspace_offboarding_snapshot(target,member,successor);
  IF (snapshot->>'revision')::integer<>expected_revision OR snapshot->>'fingerprint'<>expected_fingerprint
    OR (snapshot->>'eligible')::boolean IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace offboarding plan changed or successor unavailable';
  END IF;
  PERFORM public.require_workspace_offboarding(target,member,session_digest);
  INSERT INTO public.workspace_offboarding_events(workspace_id,member_id,revision,actor_id,successor_id,request_id,
    fingerprint,resources,counts,transaction_id)
    VALUES(target,member,expected_revision+1,actor,successor,request_key,expected_fingerprint,snapshot->'resources',
      snapshot->'counts',pg_current_xact_id());

  FOR resource IN SELECT value FROM jsonb_array_elements(snapshot->'resources') ORDER BY value->>'kind',value->>'id' LOOP
    CASE resource->>'kind'
      WHEN 'project' THEN PERFORM public.transfer_workspace_project_lead(target,(resource->>'id')::uuid,member,successor);
      WHEN 'task' THEN UPDATE public.tasks t SET assignee_id=successor WHERE t.workspace_id=target AND t.id=(resource->>'id')::uuid;
      WHEN 'event' THEN UPDATE public.calendar_events e SET organizer_id=successor WHERE e.workspace_id=target AND e.id=(resource->>'id')::uuid;
      WHEN 'folder' THEN
        WITH moved AS (
          UPDATE public.storage_folders f SET owner_id=successor,revision=f.revision+1
          WHERE f.workspace_id=target AND f.id=(resource->>'id')::uuid RETURNING f.*
        )
        INSERT INTO public.storage_folder_events(workspace_id,folder_id,revision,actor_id,scope,access_mode,project_id)
          SELECT target,f.id,f.revision,actor,f.scope,f.access_mode,f.project_id FROM moved f;
    END CASE;
  END LOOP;

  PERFORM public.require_workspace_offboarding(target,member,session_digest);
  SELECT * INTO result FROM public.transition_workspace_membership(target,member,'revoked',expected_revision,session_digest);
  IF result.outcome='mfa_required' THEN RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required'; END IF;
  IF result.outcome<>'saved' OR result.revision<>expected_revision+1 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Membership offboarding state changed';
  END IF;
  RETURN jsonb_build_object('status','revoked','revision',result.revision,'counts',snapshot->'counts');
END $$;

CREATE FUNCTION read_workspace_offboarding_counts(target uuid, member uuid, event_revision integer, session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_read_workspace_membership_audit(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace membership audit access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN (SELECT e.counts FROM public.workspace_offboarding_events e
    WHERE e.workspace_id=target AND e.member_id=member AND e.revision=event_revision);
END $$;

REVOKE ALL ON FUNCTION can_prepare_workspace_offboarding(uuid,uuid),require_workspace_offboarding(uuid,uuid,text),
  workspace_offboarding_resources(uuid,uuid),workspace_offboarding_finance_pending(uuid,uuid),workspace_offboarding_snapshot(uuid,uuid,uuid),
  preview_workspace_offboarding(uuid,uuid,uuid,text),require_workspace_handover_before_revocation(),
  workspace_offboarding_assignment_authorized(uuid,uuid,uuid,uuid),transfer_workspace_project_lead(uuid,uuid,uuid,uuid),
  complete_workspace_offboarding(uuid,uuid,uuid,integer,text,uuid,text),read_workspace_offboarding_counts(uuid,uuid,integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_prepare_workspace_offboarding(uuid,uuid),preview_workspace_offboarding(uuid,uuid,uuid,text),
  complete_workspace_offboarding(uuid,uuid,uuid,integer,text,uuid,text),read_workspace_offboarding_counts(uuid,uuid,integer,text) TO dashboard_runtime;
