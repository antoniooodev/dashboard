CREATE TABLE workspace_departments (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100 AND btrim(name)=name),
  parent_id uuid CHECK (parent_id<>id),
  revision integer NOT NULL CHECK (revision>0),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,name),
  FOREIGN KEY (workspace_id,parent_id) REFERENCES workspace_departments(workspace_id,id)
);

ALTER TABLE workspace_departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_departments FORCE ROW LEVEL SECURITY;
CREATE POLICY read_managed_workspace_departments ON workspace_departments
  FOR SELECT TO dashboard_runtime
  USING (permitted_workspace(workspace_id) AND manages_workspace_teams(workspace_id));
CREATE POLICY manage_workspace_departments ON workspace_departments
  TO CURRENT_USER USING (true);
GRANT SELECT ON workspace_departments TO dashboard_runtime;

CREATE TABLE workspace_department_events (
  workspace_id uuid NOT NULL,
  department_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  name text NOT NULL,
  parent_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,department_id,revision),
  FOREIGN KEY (workspace_id,department_id) REFERENCES workspace_departments,
  FOREIGN KEY (workspace_id,parent_id) REFERENCES workspace_departments(workspace_id,id),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);

ALTER TABLE workspace_department_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_department_events FORCE ROW LEVEL SECURITY;
CREATE POLICY append_workspace_department_events ON workspace_department_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);
CREATE POLICY inspect_workspace_department_events ON workspace_department_events
  FOR SELECT TO CURRENT_USER USING (true);

CREATE FUNCTION save_workspace_department(
  target uuid, session_digest text, department_id uuid, next_name text,
  next_parent uuid, expected_revision integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_departments%ROWTYPE;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace department administration denied';
  END IF;
  -- Serialize hierarchy writes before comparing the current parent and checking ancestors.
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_team_managers g
    WHERE g.workspace_id=target AND g.user_id=actor FOR SHARE;
  IF NOT FOUND OR public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace department administration denied';
  END IF;
  IF NOT EXISTS (
    SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=actor AND s.membership_mfa
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes'
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
  IF department_id IS NULL OR expected_revision IS NULL OR expected_revision<0
    OR next_name IS NULL OR char_length(next_name) NOT BETWEEN 1 AND 100 OR btrim(next_name)<>next_name THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid department fields';
  END IF;

  SELECT d.* INTO previous FROM public.workspace_departments d
    WHERE d.workspace_id=target AND d.id=department_id;
  IF previous.name=next_name AND previous.parent_id IS NOT DISTINCT FROM next_parent THEN
    RETURN jsonb_build_object('id',department_id,'name',next_name,'parent_id',next_parent,'revision',previous.revision);
  END IF;
  IF coalesce(previous.revision,0)<>expected_revision OR expected_revision=2147483647
    OR EXISTS (SELECT FROM public.workspace_departments d
      WHERE d.workspace_id=target AND d.name=next_name AND d.id<>department_id) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Department name or revision changed';
  END IF;
  IF next_parent=department_id OR EXISTS (
    WITH RECURSIVE ancestors(id,parent_id) AS (
      SELECT d.id,d.parent_id FROM public.workspace_departments d
        WHERE d.workspace_id=target AND d.id=next_parent
      UNION
      SELECT d.id,d.parent_id FROM public.workspace_departments d
        JOIN ancestors a ON a.parent_id=d.id WHERE d.workspace_id=target
    )
    SELECT FROM ancestors WHERE id=department_id
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Department move would create a cycle';
  END IF;
  IF next_parent IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.workspace_departments d WHERE d.workspace_id=target AND d.id=next_parent
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Department parent unavailable';
  END IF;

  INSERT INTO public.workspace_departments(workspace_id,id,name,parent_id,revision)
    VALUES(target,department_id,next_name,next_parent,expected_revision+1)
    ON CONFLICT (workspace_id,id) DO UPDATE
    SET name=EXCLUDED.name,parent_id=EXCLUDED.parent_id,revision=EXCLUDED.revision;
  INSERT INTO public.workspace_department_events(workspace_id,department_id,revision,actor_id,name,parent_id)
    VALUES(target,department_id,expected_revision+1,actor,next_name,next_parent);
  RETURN jsonb_build_object('id',department_id,'name',next_name,'parent_id',next_parent,'revision',expected_revision+1);
END $$;

REVOKE ALL ON FUNCTION save_workspace_department(uuid,text,uuid,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_workspace_department(uuid,text,uuid,text,uuid,integer) TO dashboard_runtime;
