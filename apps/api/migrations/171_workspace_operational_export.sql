CREATE FUNCTION operation_export_workspace() RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT nullif(current_setting('app.operation_export_workspace',true),'')::uuid
$$;
REVOKE ALL ON FUNCTION operation_export_workspace() FROM PUBLIC;

CREATE POLICY workspace_export_projects ON projects FOR SELECT TO CURRENT_USER
  USING(workspace_id=public.operation_export_workspace());
CREATE POLICY workspace_export_tasks ON tasks FOR SELECT TO CURRENT_USER
  USING(workspace_id=public.operation_export_workspace() AND shared);

CREATE FUNCTION generate_workspace_operational_export(target uuid,operation uuid) RETURNS TABLE(document text,digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public
  SET app.operation_export_workspace='' SET TimeZone='UTC' AS $$
DECLARE initial public.workspace_operation_events%ROWTYPE;
DECLARE project_rows jsonb;
DECLARE task_rows jsonb;
DECLARE note_rows jsonb;
BEGIN
  initial := public.authorized_workspace_operation(target,operation);
  IF initial.kind<>'export' OR EXISTS(
    SELECT FROM public.workspace_operation_events e WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,3)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT409'; END IF;
  PERFORM set_config('app.operation_export_workspace',target::text,true);
  SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) INTO project_rows FROM (
    SELECT id,name,category,code,color,description,status,starts_on,ends_on
    FROM public.projects WHERE workspace_id=target ORDER BY id LIMIT 10001
  ) p;
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO task_rows FROM (
    SELECT id,project_id,title,description,due,priority,completed_at,uncompleted_status
    FROM public.tasks WHERE workspace_id=target AND shared ORDER BY id LIMIT 10001
  ) t;
  SELECT jsonb_agg(to_jsonb(n) ORDER BY n.id) INTO note_rows FROM (
    SELECT p.id,s.project_id,p.title,p.content,p.updated_at
    FROM public.note_pages p JOIN public.note_sharing s ON (s.workspace_id,s.page_id)=(p.workspace_id,p.id)
    WHERE p.workspace_id=target AND NOT p.archived AND s.scope IN ('workspace','project')
      AND public.workspace_module_enabled(target,'notes')
      AND (s.scope='workspace' OR public.workspace_module_enabled(target,'projects'))
    ORDER BY p.id LIMIT 10001
  ) n;
  IF greatest(jsonb_array_length(project_rows),jsonb_array_length(task_rows),jsonb_array_length(note_rows))>10000 THEN
    RAISE EXCEPTION USING ERRCODE='PT422';
  END IF;
  document := jsonb_build_object(
    'schema_version',1,'workspace_id',target,'operation_id',operation,
    'workspace_revision',initial.workspace_revision,
    'projects',coalesce(project_rows,'[]'::jsonb),'shared_tasks',coalesce(task_rows,'[]'::jsonb),
    'shared_notes',coalesce(note_rows,'[]'::jsonb)
  )::text || chr(10);
  IF octet_length(document)>33554432 THEN RAISE EXCEPTION USING ERRCODE='PT422'; END IF;
  digest := encode(sha256(convert_to(document,'UTF8')),'hex');
  INSERT INTO public.workspace_operation_integrity VALUES(target,operation,'export',session_user,digest)
    ON CONFLICT(workspace_id,id,kind) DO UPDATE SET reporter_role=excluded.reporter_role,digest=excluded.digest;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION generate_workspace_operational_export(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION generate_workspace_operational_export(uuid,uuid) TO dashboard_recovery_reporter;

CREATE FUNCTION authorize_workspace_restore(target uuid,operation uuid,proof text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE initial public.workspace_operation_events%ROWTYPE;
BEGIN
  initial := public.authorized_workspace_operation(target,operation);
  IF initial.kind<>'restore' OR EXISTS(
    SELECT FROM public.workspace_operation_events e WHERE (e.workspace_id,e.operation_id,e.revision)=(target,operation,3)
  ) OR NOT EXISTS(
    SELECT FROM public.platform_recovery_events e JOIN public.workspace_operation_integrity i
      ON (i.workspace_id,i.id,i.kind,i.reporter_role)=(e.workspace_id,e.id,e.kind,e.reporter_role)
    WHERE (e.workspace_id,e.id,e.reporter_role,i.digest)=(target,initial.evidence_id,session_user,proof)
      AND e.kind='restore_preflight' AND e.outcome='passed' AND e.objects_checked
      AND e.occurred_at>clock_timestamp()-interval '24 hours'
  ) THEN RAISE EXCEPTION USING ERRCODE='PT422'; END IF;
  RETURN initial.evidence_id;
END $$;
REVOKE ALL ON FUNCTION authorize_workspace_restore(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION authorize_workspace_restore(uuid,uuid,text) TO dashboard_recovery_reporter;
