CREATE TABLE workspace_draft_templates (
  workspace_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('task','project')),
  id uuid NOT NULL,
  name text CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  fields jsonb CHECK (jsonb_typeof(fields)='object' AND octet_length(fields::text)<=20000),
  published_by uuid NOT NULL,
  published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revoked_by uuid,
  revoked_at timestamptz,
  PRIMARY KEY(workspace_id,kind,id),
  FOREIGN KEY(workspace_id,published_by) REFERENCES memberships,
  FOREIGN KEY(workspace_id,revoked_by) REFERENCES memberships,
  CHECK (
    (revoked_at IS NULL AND revoked_by IS NULL AND name IS NOT NULL AND fields IS NOT NULL) OR
    (revoked_at IS NOT NULL AND revoked_by IS NOT NULL AND name IS NULL AND fields IS NULL)
  )
);
CREATE UNIQUE INDEX workspace_draft_template_name ON workspace_draft_templates(workspace_id,kind,lower(name))
  WHERE revoked_at IS NULL;

CREATE FUNCTION can_publish_workspace_templates(target uuid, feature text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND feature IN ('tasks','projects')
    AND public.workspace_module_enabled(target,feature) AND EXISTS (
      SELECT FROM public.workspace_module_delegations d
      WHERE d.workspace_id=target AND d.module=feature AND d.user_id=public.app_user_id()
        AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp())
    );
$$;
CREATE FUNCTION require_workspace_template_publisher(target uuid, feature text, session_digest text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_publish_workspace_templates(target,feature) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace template publication denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
END $$;
REVOKE ALL ON FUNCTION can_publish_workspace_templates(uuid,text),require_workspace_template_publisher(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_publish_workspace_templates(uuid,text),require_workspace_template_publisher(uuid,text,text) TO dashboard_runtime;

ALTER TABLE workspace_draft_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_draft_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY workspace_template_operations ON workspace_draft_templates TO CURRENT_USER USING (true);
CREATE POLICY read_workspace_template ON workspace_draft_templates FOR SELECT TO dashboard_runtime USING (
  permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,kind||'s') AND
  (revoked_at IS NULL OR can_publish_workspace_templates(workspace_id,kind||'s'))
);
CREATE POLICY publish_workspace_template ON workspace_draft_templates FOR INSERT TO dashboard_runtime
  WITH CHECK (published_by=app_user_id() AND revoked_at IS NULL AND can_publish_workspace_templates(workspace_id,kind||'s'));
CREATE POLICY revoke_workspace_template ON workspace_draft_templates FOR UPDATE TO dashboard_runtime
  USING (revoked_at IS NULL AND can_publish_workspace_templates(workspace_id,kind||'s'))
  WITH CHECK (revoked_at IS NOT NULL AND revoked_by=app_user_id() AND can_publish_workspace_templates(workspace_id,kind||'s'));
GRANT SELECT, INSERT, UPDATE(name,fields,revoked_by,revoked_at) ON workspace_draft_templates TO dashboard_runtime;
