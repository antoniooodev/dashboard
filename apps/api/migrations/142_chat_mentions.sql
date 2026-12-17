CREATE TABLE chat_message_mentions (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  message_seq integer NOT NULL,
  recipient_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,thread_id,message_seq,recipient_id),
  FOREIGN KEY(workspace_id,thread_id,message_seq) REFERENCES chat_messages(workspace_id,thread_id,seq) ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,recipient_id) REFERENCES memberships
);
CREATE INDEX chat_message_mentions_inbox ON chat_message_mentions(workspace_id,recipient_id,thread_id,message_seq);
ALTER TABLE chat_message_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_message_mentions FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_message_mentions ON chat_message_mentions TO CURRENT_USER USING (true);

CREATE FUNCTION chat_mention_audience(w uuid, thread uuid, actor uuid, recipients uuid[], search text)
RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT i.id,i.name
  FROM public.chat_threads t
  JOIN public.memberships m ON m.workspace_id=t.workspace_id AND m.active
  JOIN public.identities i ON i.id=m.user_id AND i.enabled AND i.id<>actor
  WHERE t.workspace_id=w AND t.id=thread
    AND (recipients IS NULL OR i.id=ANY(recipients))
    AND (search IS NULL OR strpos(lower(i.name),lower(search))>0)
    AND (
      (t.project_id IS NULL AND EXISTS (SELECT FROM public.chat_participants p
        WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,i.id) AND p.left_at IS NULL))
      OR (t.project_id IS NOT NULL AND EXISTS (SELECT FROM public.chat_projects(w,i.id) p WHERE p.id=t.project_id))
    )
  ORDER BY lower(i.name),i.id LIMIT 15;
$$;

CREATE FUNCTION search_chat_mentions(w uuid,token_digest text,thread uuid,search text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF char_length(btrim(search)) NOT BETWEEN 1 AND 100 OR search IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid mention search';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(a) ORDER BY lower(a.name),a.id)
    FROM public.chat_mention_audience(w,thread,actor,NULL,btrim(search)) a
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION send_chat_message_with_mentions(
  w uuid,token_digest text,thread uuid,client uuid,content text,recipients uuid[]
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        previous integer;
        sent integer;
        requested uuid[];
        allowed uuid[];
BEGIN
  IF recipients IS NULL OR cardinality(recipients)>10 OR array_position(recipients,NULL) IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid message mentions';
  END IF;
  SELECT ARRAY(SELECT DISTINCT value FROM unnest(recipients) AS candidate(value) ORDER BY value) INTO requested;
  IF cardinality(requested)<>cardinality(recipients) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Duplicate message mentions';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE t.workspace_id=w AND t.id=thread FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT msg.seq INTO previous FROM public.chat_messages msg
    WHERE (msg.workspace_id,msg.thread_id,msg.author_id,msg.client_id)=(w,thread,actor,client);
  IF FOUND THEN
    IF requested IS DISTINCT FROM ARRAY(SELECT m.recipient_id FROM public.chat_message_mentions m
      WHERE (m.workspace_id,m.thread_id,m.message_seq)=(w,thread,previous) ORDER BY m.recipient_id) THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Message mention retry conflicts';
    END IF;
  ELSIF cardinality(requested)>0 THEN
    SELECT ARRAY(SELECT a.id FROM public.chat_mention_audience(w,thread,actor,requested,NULL) a ORDER BY a.id) INTO allowed;
    IF allowed IS DISTINCT FROM requested THEN
      RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Mention recipient unavailable';
    END IF;
  END IF;
  sent := public.send_chat_message(w,token_digest,thread,client,content);
  INSERT INTO public.chat_message_mentions(workspace_id,thread_id,message_seq,recipient_id)
    SELECT w,thread,sent,value FROM unnest(requested) AS candidate(value)
    ON CONFLICT DO NOTHING;
  RETURN sent;
END $$;

CREATE FUNCTION visible_workspace_chat_notices(w uuid)
RETURNS TABLE(id uuid,thread_id uuid,title text,occurred_at timestamptz,is_read boolean,kind text,message_sequence integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH mentions AS MATERIALIZED (
    SELECT msg.id,c.id AS thread_id,c.title,msg.sent_at AS occurred_at,msg.seq<=c.read_seq AS is_read,msg.seq
    FROM public.chat_message_mentions m
    JOIN public.chat_visible_threads(w,public.app_user_id()) c ON c.id=m.thread_id
    JOIN public.chat_messages msg ON (msg.workspace_id,msg.thread_id,msg.seq)=(m.workspace_id,m.thread_id,m.message_seq)
    WHERE m.workspace_id=w AND m.recipient_id=public.app_user_id()
      AND public.permitted_workspace(w) AND public.chat_enabled(w)
  )
  SELECT n.id,n.thread_id,n.title,n.occurred_at,n.is_read,'chat_message',NULL::integer
    FROM public.visible_chat_notices(w) n
    WHERE NOT EXISTS (SELECT FROM mentions m WHERE m.id=n.id)
  UNION ALL
  SELECT m.id,m.thread_id,m.title,m.occurred_at,m.is_read,'chat_mention',m.seq FROM mentions m
$$;

REVOKE ALL ON FUNCTION chat_mention_audience(uuid,uuid,uuid,uuid[],text),
  search_chat_mentions(uuid,text,uuid,text),send_chat_message_with_mentions(uuid,text,uuid,uuid,text,uuid[]),
  visible_workspace_chat_notices(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION visible_workspace_chat_notices(uuid) TO dashboard_runtime;
