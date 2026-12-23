CREATE TABLE workspace_offboarding_calendar_archive (
  workspace_id uuid NOT NULL,
  member_id uuid NOT NULL,
  membership_revision integer NOT NULL,
  event_id uuid NOT NULL,
  response text NOT NULL CHECK (response IN ('pending','accepted','declined','tentative')),
  answered_schedule integer NOT NULL,
  schedule_revision integer NOT NULL,
  PRIMARY KEY (workspace_id,member_id,event_id),
  FOREIGN KEY (workspace_id,member_id,membership_revision)
    REFERENCES workspace_membership_status_events DEFERRABLE INITIALLY DEFERRED
);

ALTER TABLE workspace_offboarding_calendar_archive ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_offboarding_calendar_archive FORCE ROW LEVEL SECURITY;
CREATE POLICY read_offboarding_calendar_archive ON workspace_offboarding_calendar_archive
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_offboarding_calendar_archive ON workspace_offboarding_calendar_archive
  FOR INSERT TO CURRENT_USER WITH CHECK (permitted_workspace(workspace_id));

CREATE OR REPLACE FUNCTION remove_revoked_workspace_membership_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target uuid := NEW.workspace_id; member uuid := NEW.user_id;
        actor uuid := public.app_user_id(); project record; team uuid;
BEGIN
  -- The Calendar revision and notification triggers record roster changes on live events.
  WITH removed AS (
    DELETE FROM public.calendar_invitations i USING public.calendar_events e
      WHERE i.workspace_id=target AND i.user_id=member AND e.workspace_id=target
        AND e.id=i.event_id AND NOT e.personal
    RETURNING i.event_id,i.response,i.answered_schedule,e.schedule_revision
  ), archived AS (
    INSERT INTO public.workspace_offboarding_calendar_archive(workspace_id,member_id,membership_revision,event_id,
      response,answered_schedule,schedule_revision)
      SELECT target,member,NEW.status_revision,r.event_id,r.response,r.answered_schedule,r.schedule_revision
      FROM removed r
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

  UPDATE public.workspace_invitations i SET cancelled_at=NEW.revoked_at,
      mail_status=CASE WHEN i.mail_status='queued' THEN 'discarded' ELSE i.mail_status END,
      mail_nonce=NULL,mail_next_attempt_at=NULL
    WHERE i.workspace_id=target AND i.issuer_id=member AND i.accepted_at IS NULL
      AND i.cancelled_at IS NULL AND i.expires_at>NEW.revoked_at;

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
