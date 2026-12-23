CREATE TABLE project_guest_grants (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  account_id uuid NOT NULL REFERENCES identities,
  issuer_id uuid NOT NULL REFERENCES identities,
  sections text[] NOT NULL CHECK (cardinality(sections) BETWEEN 1 AND 3
    AND array_position(sections,NULL) IS NULL AND sections <@ ARRAY['tasks','calendar','notes']::text[]),
  expires_at timestamptz,
  revision integer NOT NULL CHECK(revision>0),
  PRIMARY KEY(workspace_id,project_id,account_id),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects
);
CREATE INDEX project_guest_grants_account ON project_guest_grants(account_id,workspace_id,project_id);
CREATE TABLE project_guest_grant_events (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  account_id uuid NOT NULL,
  issuer_id uuid NOT NULL REFERENCES identities,
  revision integer NOT NULL,
  sections text[] NOT NULL,
  expires_at timestamptz,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,project_id,account_id,revision),
  FOREIGN KEY(workspace_id,project_id,account_id) REFERENCES project_guest_grants ON DELETE CASCADE
);
ALTER TABLE project_guest_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_guest_grants FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_project_guests ON project_guest_grants TO CURRENT_USER USING(true);
ALTER TABLE project_guest_grant_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_guest_grant_events FORCE ROW LEVEL SECURITY;
CREATE POLICY append_project_guest_events ON project_guest_grant_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION list_project_guest_grants(target uuid, project uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT public.permitted_workspace(target) OR NOT public.workspace_module_enabled(target,'projects')
     OR NOT public.project_lead(target,project) THEN
    RAISE EXCEPTION USING ERRCODE='42501';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(jsonb_build_object('account_id',g.account_id,'sections',g.sections,
         'expires_at',g.expires_at,'revision',g.revision) ORDER BY g.account_id)
    FROM public.project_guest_grants g WHERE (g.workspace_id,g.project_id)=(target,project)
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION save_project_guest(target uuid, project uuid, account uuid, session_digest text,
  expected integer, allowed_sections text[], expiry timestamptz) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_revision integer;
BEGIN
  IF NOT public.permitted_workspace(target) OR NOT public.workspace_module_enabled(target,'projects')
     OR NOT public.project_lead(target,project) OR account=actor THEN
    RAISE EXCEPTION USING ERRCODE='42501';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF expiry IS NOT NULL AND (NOT isfinite(expiry)
     OR expiry<=clock_timestamp() OR expiry>clock_timestamp()+interval '30 days') THEN
    RAISE EXCEPTION USING ERRCODE='PT400';
  END IF;
  IF expiry IS NOT NULL AND (NOT EXISTS(SELECT FROM public.identities i WHERE i.id=account AND i.enabled)
       OR EXISTS(SELECT FROM public.memberships m WHERE (m.workspace_id,m.user_id)=(target,account) AND m.active)) THEN
    RAISE EXCEPTION USING ERRCODE='PT404';
  END IF;
  SELECT g.revision INTO current_revision FROM public.project_guest_grants g
    WHERE (g.workspace_id,g.project_id,g.account_id)=(target,project,account);
  PERFORM public.check_scoped_role_revision(expected,current_revision);
  IF current_revision IS NULL AND expiry IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404'; END IF;
  INSERT INTO public.project_guest_grants VALUES(target,project,account,actor,allowed_sections,expiry,expected+1)
    ON CONFLICT(workspace_id,project_id,account_id) DO UPDATE SET
      issuer_id=excluded.issuer_id,sections=excluded.sections,expires_at=excluded.expires_at,revision=excluded.revision;
  INSERT INTO public.project_guest_grant_events(workspace_id,project_id,account_id,issuer_id,revision,sections,expires_at)
    VALUES(target,project,account,actor,expected+1,allowed_sections,expiry);
  RETURN expected+1;
END $$;

CREATE POLICY granted_project_lookup ON projects FOR SELECT TO CURRENT_USER USING (
  EXISTS(SELECT FROM public.project_guest_grants g
    WHERE (g.workspace_id,g.project_id,g.account_id,g.issuer_id)=(projects.workspace_id,projects.id,public.app_user_id(),projects.lead_id)
      AND g.expires_at>statement_timestamp())
);

CREATE FUNCTION active_guest_project_scope() RETURNS SETOF project_guest_grants
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT g.* FROM public.project_guest_grants g
  JOIN public.projects p ON (p.workspace_id,p.id,p.lead_id)=(g.workspace_id,g.project_id,g.issuer_id)
  WHERE g.account_id=public.app_user_id() AND g.expires_at>statement_timestamp()
    AND public.active_workspace_member(g.issuer_id,g.workspace_id)
    AND public.workspace_module_enabled(g.workspace_id,'projects')
$$;
CREATE FUNCTION list_my_guest_projects() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('workspace_id',g.workspace_id,'project_id',g.project_id,
    'name',p.name,'sections',g.sections,'expires_at',g.expires_at) ORDER BY p.name,g.project_id),'[]'::jsonb)
  FROM public.active_guest_project_scope() g JOIN public.projects p ON (p.workspace_id,p.id)=(g.workspace_id,g.project_id)
$$;

CREATE FUNCTION read_my_guest_project(target uuid, project uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET app.workspace_id='' SET timezone='UTC' AS $$
DECLARE grant_row public.project_guest_grants%ROWTYPE;
        guest uuid := public.app_user_id();
        result jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  SELECT g.* INTO grant_row FROM public.active_guest_project_scope() g WHERE (g.workspace_id,g.project_id)=(target,project);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404'; END IF;
  PERFORM set_config('app.user_id',grant_row.issuer_id::text,true);
  PERFORM set_config('app.workspace_id',target::text,true);
  result := jsonb_build_object(
    'name',(SELECT p.name FROM public.projects p WHERE (p.workspace_id,p.id)=(target,project)),
    'expires_at',grant_row.expires_at,
    'tasks',CASE WHEN 'tasks'=ANY(grant_row.sections) AND public.workspace_module_enabled(target,'tasks')
      THEN coalesce((SELECT jsonb_agg(to_jsonb(t)) FROM (
        SELECT id,title,due,completed_at IS NOT NULL AS completed FROM public.tasks
        WHERE (workspace_id,project_id)=(target,project) AND shared ORDER BY due,id LIMIT 100
      ) t),'[]'::jsonb) END,
    'calendar',CASE WHEN 'calendar'=ANY(grant_row.sections) AND public.workspace_module_enabled(target,'calendar')
      THEN coalesce((SELECT jsonb_agg(to_jsonb(e)) FROM (
        SELECT id,title,event_day,starts_at,ends_at FROM public.calendar_events
        WHERE (workspace_id,project_id)=(target,project) AND NOT personal AND NOT meeting_only AND NOT cancelled
          AND organizer_id=grant_row.issuer_id
        ORDER BY event_day DESC,id LIMIT 100
      ) e),'[]'::jsonb) END,
    'notes',CASE WHEN 'notes'=ANY(grant_row.sections) AND public.workspace_module_enabled(target,'notes')
      THEN coalesce((SELECT jsonb_agg(to_jsonb(n)) FROM (
        SELECT p.id,p.title,p.content FROM public.visible_note_pages p
        JOIN public.note_sharing s ON (s.workspace_id,s.page_id)=(p.workspace_id,p.id)
        WHERE (s.workspace_id,s.project_id)=(target,project) AND s.scope='project' AND NOT p.archived
        ORDER BY p.updated_at DESC,p.id LIMIT 100
      ) n),'[]'::jsonb) END
  );
  PERFORM set_config('app.user_id',guest::text,true);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION list_project_guest_grants(uuid,uuid),save_project_guest(uuid,uuid,uuid,text,integer,text[],timestamptz),
  active_guest_project_scope(),list_my_guest_projects(),read_my_guest_project(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_project_guest_grants(uuid,uuid),save_project_guest(uuid,uuid,uuid,text,integer,text[],timestamptz),
  list_my_guest_projects(),read_my_guest_project(uuid,uuid) TO dashboard_runtime;
