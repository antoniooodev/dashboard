CREATE FUNCTION search_meetings(target uuid, query text, after_id uuid)
RETURNS TABLE(id uuid, title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT m.id,e.title
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  WHERE m.workspace_id=target
    AND public.permitted_workspace(target) AND public.meeting_enabled(target)
    AND (after_id IS NULL OR m.id>after_id)
    AND (strpos(lower(e.title),lower(query))>0 OR strpos(lower(e.description),lower(query))>0)
    AND public.meeting_payload(target,m.id) IS NOT NULL
  ORDER BY m.id LIMIT 31
$$;
REVOKE ALL ON FUNCTION search_meetings(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_meetings(uuid,text,uuid) TO dashboard_runtime;
