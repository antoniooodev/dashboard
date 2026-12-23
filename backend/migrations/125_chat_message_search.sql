CREATE FUNCTION search_chat_messages(target uuid, query text, after_id uuid)
RETURNS TABLE(id uuid, thread_id uuid, seq integer, excerpt text, thread_title text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT m.id,m.thread_id,m.seq,
    (CASE WHEN matched.position>40 THEN '…' ELSE '' END) ||
      substring(m.body FROM greatest(1,matched.position-39) FOR 200) ||
      (CASE WHEN char_length(m.body)>=greatest(1,matched.position-39)+200 THEN '…' ELSE '' END),
    t.title
  FROM public.chat_visible_threads(target,public.app_user_id()) t
  JOIN public.chat_messages m ON m.workspace_id=target AND m.thread_id=t.id
  CROSS JOIN LATERAL (VALUES (strpos(lower(m.body),lower(query)))) AS matched(position)
  WHERE public.permitted_workspace(target) AND public.chat_enabled(target)
    AND btrim(query)<>'' AND char_length(query)<=160 AND matched.position>0
    AND (after_id IS NULL OR m.id>after_id)
  ORDER BY m.id LIMIT 31
$$;
REVOKE ALL ON FUNCTION search_chat_messages(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_chat_messages(uuid,text,uuid) TO dashboard_runtime;
