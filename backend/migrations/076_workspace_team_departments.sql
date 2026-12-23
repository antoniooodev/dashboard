CREATE TABLE workspace_team_departments (
  workspace_id uuid NOT NULL,
  team_id uuid NOT NULL,
  department_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,team_id),
  FOREIGN KEY (workspace_id,team_id) REFERENCES workspace_teams(workspace_id,id),
  FOREIGN KEY (workspace_id,department_id) REFERENCES workspace_departments(workspace_id,id)
);
CREATE INDEX workspace_team_departments_by_department
  ON workspace_team_departments(workspace_id,department_id);
ALTER TABLE workspace_team_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_team_departments FORCE ROW LEVEL SECURITY;
CREATE POLICY read_managed_workspace_team_departments ON workspace_team_departments
  FOR SELECT TO dashboard_runtime
  USING (permitted_workspace(workspace_id) AND manages_workspace_teams(workspace_id));
CREATE POLICY manage_workspace_team_departments ON workspace_team_departments
  TO CURRENT_USER USING (true);
GRANT SELECT ON workspace_team_departments TO dashboard_runtime;

ALTER TABLE workspace_team_events ADD COLUMN department_change jsonb;

CREATE FUNCTION save_workspace_team(
  target uuid, session_digest text, team_id uuid, next_name text,
  next_members uuid[], expected_revision integer, next_department uuid, change_department boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous_name text;
        previous_revision integer;
        previous_members uuid[];
        previous_department uuid;
        saved_department uuid;
        members uuid[];
        eligible_members integer;
        department_change jsonb;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace team administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_team_managers g
    WHERE g.workspace_id=target AND g.user_id=actor FOR SHARE;
  IF NOT FOUND OR public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace team administration denied';
  END IF;
  IF NOT EXISTS (SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=actor AND s.membership_mfa
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
  IF team_id IS NULL OR expected_revision IS NULL OR expected_revision<0
    OR next_name IS NULL OR char_length(next_name) NOT BETWEEN 1 AND 100 OR btrim(next_name)<>next_name
    OR next_members IS NULL OR cardinality(next_members)>500 OR change_department IS NULL
    OR coalesce(array_ndims(next_members),1)<>1 OR array_position(next_members,NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid team fields';
  END IF;
  members := ARRAY(SELECT DISTINCT member FROM unnest(next_members) member ORDER BY member);

  SELECT t.name,t.revision,d.department_id,ARRAY(SELECT m.user_id FROM public.workspace_team_members m
    WHERE m.workspace_id=t.workspace_id AND m.team_id=t.id ORDER BY m.user_id)
  INTO previous_name,previous_revision,previous_department,previous_members
  FROM public.workspace_teams t LEFT JOIN public.workspace_team_departments d
    ON d.workspace_id=t.workspace_id AND d.team_id=t.id
  WHERE t.workspace_id=target AND t.id=save_workspace_team.team_id;

  saved_department := CASE WHEN change_department THEN next_department ELSE previous_department END;
  IF previous_name=next_name AND previous_members=members
    AND previous_department IS NOT DISTINCT FROM saved_department THEN
    RETURN jsonb_build_object('id',team_id,'name',next_name,'members',members,
      'revision',previous_revision,'department_id',saved_department);
  END IF;
  IF previous_revision IS NOT NULL AND actor=ANY(members) AND NOT actor=ANY(previous_members) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Self-assignment to an existing team is denied';
  END IF;
  IF coalesce(previous_revision,0)<>expected_revision OR expected_revision=2147483647
    OR EXISTS (SELECT FROM public.workspace_teams t WHERE t.workspace_id=target AND t.name=next_name AND t.id<>save_workspace_team.team_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace team name or revision changed';
  END IF;
  IF saved_department IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.workspace_departments d WHERE d.workspace_id=target AND d.id=saved_department
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Workspace department unavailable';
  END IF;
  IF previous_name IS DISTINCT FROM next_name OR previous_members IS DISTINCT FROM members THEN
    PERFORM 1 FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE m.workspace_id=target AND m.user_id=ANY(members) AND m.active AND i.enabled FOR SHARE OF m,i;
    GET DIAGNOSTICS eligible_members = ROW_COUNT;
    IF eligible_members<>cardinality(members) THEN
      RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid team member';
    END IF;
  END IF;

  INSERT INTO public.workspace_teams(workspace_id,id,name,revision)
    VALUES(target,team_id,next_name,expected_revision+1)
    ON CONFLICT (workspace_id,id) DO UPDATE SET name=EXCLUDED.name,revision=EXCLUDED.revision;
  IF previous_members IS DISTINCT FROM members THEN
    DELETE FROM public.workspace_team_members m WHERE m.workspace_id=target AND m.team_id=save_workspace_team.team_id;
    INSERT INTO public.workspace_team_members(workspace_id,team_id,user_id)
      SELECT target,team_id,unnest(members);
  END IF;
  IF previous_department IS DISTINCT FROM saved_department THEN
    department_change := jsonb_build_object(
      'previousName',(SELECT name FROM public.workspace_departments WHERE workspace_id=target AND id=previous_department),
      'name',(SELECT name FROM public.workspace_departments WHERE workspace_id=target AND id=saved_department));
    IF saved_department IS NULL THEN
      DELETE FROM public.workspace_team_departments d WHERE d.workspace_id=target AND d.team_id=save_workspace_team.team_id;
    ELSE
      INSERT INTO public.workspace_team_departments(workspace_id,team_id,department_id)
        VALUES(target,team_id,saved_department)
        ON CONFLICT ON CONSTRAINT workspace_team_departments_pkey
        DO UPDATE SET department_id=EXCLUDED.department_id;
    END IF;
  END IF;
  INSERT INTO public.workspace_team_events(workspace_id,team_id,revision,actor_id,name,members,department_change)
    VALUES(target,team_id,expected_revision+1,actor,next_name,members,department_change);

  RETURN jsonb_build_object('id',team_id,'name',next_name,'members',members,
    'revision',expected_revision+1,'department_id',saved_department);
END $$;
REVOKE ALL ON FUNCTION save_workspace_team(uuid,text,uuid,text,uuid[],integer,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_workspace_team(uuid,text,uuid,text,uuid[],integer,uuid,boolean) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION save_workspace_team(
  target uuid, session_digest text, team_id uuid, next_name text, next_members uuid[], expected_revision integer
) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.save_workspace_team(target,session_digest,team_id,next_name,next_members,expected_revision,NULL,false)
    - 'department_id'
$$;

CREATE OR REPLACE VIEW workspace_settings_audit_entries AS
  SELECT e.workspace_id, 'module'::text AS source, e.module AS entry_key, e.revision,
    e.occurred_at, e.actor_id, NULL::uuid AS member_id,
    jsonb_build_object('module',e.module,'enabled',e.enabled) AS change
  FROM workspace_module_changes e
  UNION ALL
  SELECT e.workspace_id, 'calendar_publisher',
    encode(sha256(uuid_send(e.workspace_id)||uuid_send(e.member_id)),'hex'), e.revision,
    e.occurred_at, e.actor_id, e.member_id, jsonb_build_object('enabled',e.enabled)
  FROM workspace_calendar_publisher_events e
  UNION ALL
  SELECT e.workspace_id, 'storage_quota', '-', e.revision, e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object('previousQuotaBytes',e.previous_quota_bytes::text,'quotaBytes',e.quota_bytes::text)
  FROM workspace_storage_quota_events e
  UNION ALL
  SELECT e.workspace_id, 'timezone', '-', e.revision, e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object('previousTimezone',e.previous_timezone,'timezone',e.timezone)
  FROM workspace_timezone_changes e
  UNION ALL
  SELECT e.workspace_id, 'team',
    encode(sha256(uuid_send(e.workspace_id)||uuid_send(e.team_id)),'hex'), e.revision,
    e.occurred_at, e.actor_id, NULL::uuid,
    jsonb_build_object(
      'teamName',e.name,'previousTeamName',previous.name,'created',e.revision=1,
      'memberCount',cardinality(e.members),'previousMemberCount',cardinality(previous.members),
      'addedMemberCount',CASE WHEN previous.revision IS NOT NULL THEN (
        SELECT count(*) FROM unnest(e.members) AS member(user_id)
        WHERE member.user_id<>ALL(previous.members)) END,
      'removedMemberCount',CASE WHEN previous.revision IS NOT NULL THEN (
        SELECT count(*) FROM unnest(previous.members) AS member(user_id)
        WHERE member.user_id<>ALL(e.members)) END
    ) || CASE WHEN e.department_change IS NULL THEN '{}'::jsonb
      ELSE jsonb_build_object('departmentChange',e.department_change) END
  FROM workspace_team_events e
  LEFT JOIN workspace_team_events previous ON previous.workspace_id=e.workspace_id
    AND previous.team_id=e.team_id AND previous.revision=e.revision-1;
