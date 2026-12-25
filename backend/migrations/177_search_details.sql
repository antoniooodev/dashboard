-- Search results name their project and show where the text was found. The
-- functions only gain columns, so an earlier API release keeps working.

-- Plain text around the first match, or null when the text has none.
CREATE FUNCTION search_excerpt(body text, query text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path=pg_catalog,public AS $$
  SELECT (CASE WHEN found.position>40 THEN '…' ELSE '' END) ||
    substring(line.body FROM greatest(1,found.position-39) FOR 200) ||
    (CASE WHEN char_length(line.body)>=greatest(1,found.position-39)+200 THEN '…' ELSE '' END)
  FROM (SELECT btrim(regexp_replace($1,'\s+',' ','g'))) AS line(body)
  CROSS JOIN LATERAL (VALUES (strpos(lower(line.body),lower($2)))) AS found(position)
  WHERE $2<>'' AND found.position>0
$$;

DROP FUNCTION search_meetings(uuid,text,uuid);
CREATE FUNCTION search_meetings(target uuid, query text, after_id uuid)
RETURNS TABLE(id uuid, title text, project_id uuid, starts_at timestamptz, excerpt text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT m.id,e.title,e.project_id,e.starts_at,public.search_excerpt(e.description,query)
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  WHERE m.workspace_id=target
    AND public.permitted_workspace(target) AND public.meeting_enabled(target)
    AND (after_id IS NULL OR m.id>after_id)
    AND (strpos(lower(e.title),lower(query))>0 OR strpos(lower(e.description),lower(query))>0)
    AND public.meeting_payload(target,m.id) IS NOT NULL
  ORDER BY m.id LIMIT 31
$$;

DROP FUNCTION search_chat_messages(uuid,text,uuid);
CREATE FUNCTION search_chat_messages(target uuid, query text, after_id uuid)
RETURNS TABLE(id uuid, thread_id uuid, seq integer, excerpt text, thread_title text, project_id uuid, sent_at timestamptz, author text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT m.id,m.thread_id,m.seq,
    (CASE WHEN matched.position>40 THEN '…' ELSE '' END) ||
      substring(m.body FROM greatest(1,matched.position-39) FOR 200) ||
      (CASE WHEN char_length(m.body)>=greatest(1,matched.position-39)+200 THEN '…' ELSE '' END),
    t.title,t.project_id,m.sent_at,i.name
  FROM public.chat_visible_threads(target,public.app_user_id()) t
  JOIN public.chat_messages m ON m.workspace_id=target AND m.thread_id=t.id
  JOIN public.identities i ON i.id=m.author_id
  CROSS JOIN LATERAL (VALUES (strpos(lower(m.body),lower(query)))) AS matched(position)
  WHERE m.moderated_at IS NULL AND public.permitted_workspace(target) AND public.chat_enabled(target)
    AND btrim(query)<>'' AND char_length(query)<=160 AND matched.position>0
    AND (after_id IS NULL OR m.id>after_id)
  ORDER BY m.id LIMIT 31
$$;

REVOKE ALL ON FUNCTION search_excerpt(text,text),search_meetings(uuid,text,uuid),
  search_chat_messages(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_excerpt(text,text),search_meetings(uuid,text,uuid),
  search_chat_messages(uuid,text,uuid) TO dashboard_runtime;
