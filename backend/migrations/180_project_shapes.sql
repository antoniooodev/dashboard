-- Four more project colors, and the solid that stands for a project. Without a
-- chosen solid the interface takes the one that goes with the color.
ALTER TABLE projects DROP CONSTRAINT projects_color_check;
ALTER TABLE projects ADD CONSTRAINT projects_color_check
  CHECK (color IN ('blue','violet','teal','amber','rose','sky','green','earth'));
ALTER TABLE projects ADD COLUMN shape text CHECK (shape ~ '^[a-z][a-z0-9-]{0,23}$');

DROP TRIGGER advance_project_details_version ON projects;
CREATE TRIGGER advance_project_details_version
 BEFORE UPDATE OF code,name,category,color,shape,description,status,starts_on,ends_on,workspace_team_id ON projects
 FOR EACH ROW EXECUTE FUNCTION advance_project_details_version();
GRANT UPDATE(shape) ON projects TO dashboard_runtime;

CREATE OR REPLACE FUNCTION read_person_card(w uuid,person uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.person_summary(person)||jsonb_build_object(
    'about',coalesce((SELECT c.about FROM public.person_cards c WHERE c.user_id=person),''),
    'own',person=public.app_user_id(),
    'projects',CASE WHEN public.workspace_module_enabled(w,'projects') THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'color',p.color,'shape',p.shape) ORDER BY p.name,p.id)
      FROM public.projects p WHERE p.workspace_id=w AND NOT EXISTS (
        SELECT FROM unnest(ARRAY[person,public.app_user_id()]) wanted
        WHERE p.lead_id IS DISTINCT FROM wanted AND NOT EXISTS (
          SELECT FROM public.project_members r WHERE (r.workspace_id,r.project_id,r.user_id)=(w,p.id,wanted)))
    ),'[]'::jsonb) ELSE '[]'::jsonb END,
    'teams',coalesce((
      SELECT jsonb_agg(t.name ORDER BY t.name) FROM public.workspace_teams t
      WHERE t.workspace_id=w AND NOT EXISTS (
        SELECT FROM unnest(ARRAY[person,public.app_user_id()]) wanted
        WHERE NOT EXISTS (
          SELECT FROM public.workspace_team_members r WHERE (r.workspace_id,r.team_id,r.user_id)=(w,t.id,wanted)))
    ),'[]'::jsonb))
  WHERE public.person_readable(w,person)
$$;
