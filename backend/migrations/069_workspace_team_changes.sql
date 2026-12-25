CREATE POLICY inspect_workspace_team_events ON workspace_team_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY lock_workspace_team_manager ON workspace_team_managers
  FOR UPDATE TO CURRENT_USER USING (true);

CREATE FUNCTION save_workspace_team(
  target uuid, session_digest text, team_id uuid, next_name text,
  next_members uuid[], expected_revision integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous_name text;
        previous_revision integer;
        previous_members uuid[];
        members uuid[];
        eligible_members integer;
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
    OR next_members IS NULL OR cardinality(next_members)>500
    OR coalesce(array_ndims(next_members),1)<>1 OR array_position(next_members,NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid team fields';
  END IF;
  members := ARRAY(SELECT DISTINCT member FROM unnest(next_members) member ORDER BY member);

  SELECT t.name,t.revision,ARRAY(SELECT m.user_id FROM public.workspace_team_members m
    WHERE m.workspace_id=t.workspace_id AND m.team_id=t.id ORDER BY m.user_id)
  INTO previous_name,previous_revision,previous_members
  FROM public.workspace_teams t WHERE t.workspace_id=target AND t.id=save_workspace_team.team_id;

  IF previous_name=next_name AND previous_members=members THEN
    RETURN jsonb_build_object('id',team_id,'name',next_name,'members',members,'revision',previous_revision);
  END IF;
  IF previous_revision IS NOT NULL AND actor=ANY(members) AND NOT actor=ANY(previous_members) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Self-assignment to an existing team is denied';
  END IF;
  IF coalesce(previous_revision,0)<>expected_revision OR expected_revision=2147483647
    OR EXISTS (SELECT FROM public.workspace_teams t WHERE t.workspace_id=target AND t.name=next_name AND t.id<>save_workspace_team.team_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace team name or revision changed';
  END IF;
  PERFORM 1 FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
    WHERE m.workspace_id=target AND m.user_id=ANY(members) AND m.active AND i.enabled FOR SHARE OF m,i;
  GET DIAGNOSTICS eligible_members = ROW_COUNT;
  IF eligible_members<>cardinality(members) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid team member';
  END IF;

  INSERT INTO public.workspace_teams(workspace_id,id,name,revision)
    VALUES(target,team_id,next_name,expected_revision+1)
    ON CONFLICT (workspace_id,id) DO UPDATE SET name=EXCLUDED.name,revision=EXCLUDED.revision;
  DELETE FROM public.workspace_team_members m WHERE m.workspace_id=target AND m.team_id=save_workspace_team.team_id;
  INSERT INTO public.workspace_team_members(workspace_id,team_id,user_id)
    SELECT target,team_id,unnest(members);
  INSERT INTO public.workspace_team_events(workspace_id,team_id,revision,actor_id,name,members)
    VALUES(target,team_id,expected_revision+1,actor,next_name,members);

  RETURN jsonb_build_object('id',team_id,'name',next_name,'members',members,'revision',expected_revision+1);
END $$;

REVOKE ALL ON FUNCTION save_workspace_team(uuid,text,uuid,text,uuid[],integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_workspace_team(uuid,text,uuid,text,uuid[],integer) TO dashboard_runtime;
REVOKE INSERT, UPDATE(name,revision) ON workspace_teams FROM dashboard_runtime;
REVOKE INSERT, DELETE ON workspace_team_members FROM dashboard_runtime;
REVOKE INSERT ON workspace_team_events FROM dashboard_runtime;
