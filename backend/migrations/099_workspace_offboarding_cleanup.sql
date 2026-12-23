CREATE POLICY offboarding_remove_project_members ON project_members FOR DELETE TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_remove_team_members ON workspace_team_members FOR DELETE TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_update_teams ON workspace_teams FOR UPDATE TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY offboarding_team_history ON workspace_team_events FOR INSERT TO CURRENT_USER
  WITH CHECK (permitted_workspace(workspace_id) AND actor_id=app_user_id());
CREATE POLICY offboarding_remove_note_readers ON note_readers FOR DELETE TO CURRENT_USER
  USING (permitted_workspace(workspace_id));

DO $$
BEGIN
  EXECUTE format('ALTER POLICY invitation_context ON calendar_invitations USING (
    permitted_workspace(workspace_id) AND (workspace_module_enabled(workspace_id,''calendar'')
      OR pg_has_role(current_user,%L,''USAGE'')))',current_user);
END $$;

CREATE OR REPLACE FUNCTION workspace_offboarding_assignment_authorized(w uuid, task uuid, previous_assignee uuid, assignee uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT (assignee IS NULL AND pg_trigger_depth()>1
      AND EXISTS (SELECT FROM public.memberships m
        WHERE m.workspace_id=w AND m.user_id=previous_assignee AND m.revoked_at IS NOT NULL))
    OR EXISTS (SELECT FROM public.workspace_offboarding_events e
      WHERE e.workspace_id=w AND e.transaction_id=pg_current_xact_id_if_assigned()
        AND e.member_id=previous_assignee AND e.successor_id=assignee AND e.actor_id=public.app_user_id()
        AND e.resources @> jsonb_build_array(jsonb_build_object('kind','task','id',task::text)));
$$;

CREATE FUNCTION remove_revoked_workspace_membership_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target uuid := NEW.workspace_id; member uuid := NEW.user_id;
        actor uuid := public.app_user_id(); project record; team uuid;
BEGIN
  -- The Calendar revision and notification triggers record roster changes on live events.
  WITH removed AS (
    DELETE FROM public.calendar_invitations i USING public.calendar_events e
      WHERE i.workspace_id=target AND i.user_id=member AND e.workspace_id=target
        AND e.id=i.event_id AND NOT e.personal
    RETURNING i.event_id
  )
  UPDATE public.calendar_events e SET changed_at=clock_timestamp()
    FROM removed r WHERE e.workspace_id=target AND e.id=r.event_id AND NOT e.cancelled
      AND e.xmin IS DISTINCT FROM pg_current_xact_id_if_assigned()::xid
      AND (CASE WHEN e.ends_at IS NOT NULL THEN e.ends_at>statement_timestamp()
        ELSE coalesce(e.event_last_day,e.event_day)>=
          (statement_timestamp() AT TIME ZONE coalesce((SELECT s.timezone FROM public.workspace_timezone_settings s
            WHERE s.workspace_id=target),'UTC'))::date END);

  FOR project IN
    SELECT m.project_id,CASE WHEN d.user_id IS NULL THEN 'member' ELSE 'delegate' END AS previous_role
      FROM public.project_members m LEFT JOIN public.project_delegates d USING (workspace_id,project_id,user_id)
      WHERE m.workspace_id=target AND m.user_id=member ORDER BY m.project_id
  LOOP
    DELETE FROM public.project_delegates d
      WHERE d.workspace_id=target AND d.project_id=project.project_id AND d.user_id=member;
    -- The roster foreign key clears finished assignments and keeps assignment history.
    DELETE FROM public.project_members m
      WHERE m.workspace_id=target AND m.project_id=project.project_id AND m.user_id=member;
    INSERT INTO public.project_team_events(workspace_id,project_id,revision,actor_id,member_id,previous_role,role)
      SELECT target,project.project_id,coalesce(max(e.revision),0)+1,actor,member,project.previous_role,'removed'
      FROM public.project_team_events e WHERE e.workspace_id=target AND e.project_id=project.project_id;
  END LOOP;

  FOR team IN
    DELETE FROM public.workspace_team_members m
      WHERE m.workspace_id=target AND m.user_id=member RETURNING m.team_id
  LOOP
    WITH revised AS (
      UPDATE public.workspace_teams t SET revision=t.revision+1
        WHERE t.workspace_id=target AND t.id=team RETURNING t.id,t.name,t.revision
    )
    INSERT INTO public.workspace_team_events(workspace_id,team_id,revision,actor_id,name,members)
      SELECT target,t.id,t.revision,actor,t.name,ARRAY(
        SELECT m.user_id FROM public.workspace_team_members m
        WHERE m.workspace_id=target AND m.team_id=t.id ORDER BY m.user_id)
      FROM revised t;
  END LOOP;

  DELETE FROM public.note_readers r WHERE r.workspace_id=target AND r.user_id=member;
  DELETE FROM public.workspace_calendar_publishers g WHERE g.workspace_id=target AND g.user_id=member;
  DELETE FROM public.workspace_calendar_publisher_delegations g WHERE g.workspace_id=target AND g.operator_id=member;
  DELETE FROM public.workspace_module_delegations g WHERE g.workspace_id=target AND g.user_id=member;
  DELETE FROM public.workspace_storage_quota_delegations g WHERE g.workspace_id=target AND g.user_id=member;
  DELETE FROM public.workspace_timezone_delegations g WHERE g.workspace_id=target AND g.user_id=member;
  DELETE FROM public.workspace_credential_reset_delegations g WHERE g.workspace_id=target AND g.operator_id=member;
  DELETE FROM public.workspace_offboarding_delegations g WHERE g.workspace_id=target AND g.operator_id=member;
  DELETE FROM public.finance_approver_delegations g WHERE g.workspace_id=target AND g.user_id=member;
  DELETE FROM public.finance_report_readers g WHERE g.workspace_id=target AND g.user_id=member;
  UPDATE public.memberships m SET may_create_projects=false
    WHERE m.workspace_id=target AND m.user_id=member AND m.may_create_projects;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION remove_revoked_workspace_membership_access() FROM PUBLIC;
CREATE TRIGGER remove_workspace_access_on_revocation AFTER UPDATE OF revoked_at ON memberships
FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION remove_revoked_workspace_membership_access();

ALTER TABLE workspace_offboarding_events ALTER COLUMN successor_id DROP NOT NULL,
  ADD CHECK (successor_id IS NOT NULL OR resources='[]'::jsonb);

CREATE OR REPLACE FUNCTION complete_workspace_offboarding(target uuid, member uuid, successor uuid, expected_revision integer,
  expected_fingerprint text, request_key uuid, session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); receipt public.workspace_offboarding_events%ROWTYPE;
        snapshot jsonb; resource jsonb; result record;
BEGIN
  IF expected_revision IS NULL OR expected_revision<1 OR expected_revision=2147483647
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
    OR snapshot->'blockers'<>'[]'::jsonb
    OR (successor IS NULL AND snapshot->'resources'<>'[]'::jsonb) THEN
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
