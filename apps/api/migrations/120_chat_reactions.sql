CREATE TABLE chat_reactions (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  message_seq integer NOT NULL,
  user_id uuid NOT NULL,
  code text NOT NULL CHECK (code IN ('like','heart','celebrate')),
  PRIMARY KEY (workspace_id,thread_id,message_seq,user_id,code),
  FOREIGN KEY (workspace_id,thread_id,message_seq) REFERENCES chat_messages(workspace_id,thread_id,seq) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);

ALTER TABLE chat_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_reactions FORCE ROW LEVEL SECURITY;
CREATE POLICY own_chat_reactions ON chat_reactions TO CURRENT_USER USING (true);

CREATE FUNCTION chat_message_reactions(w uuid, thread uuid, message integer, actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(reaction) ORDER BY reaction.code),'[]'::jsonb) FROM (
    SELECT r.code,count(*)::int AS count,bool_or(r.user_id=actor) AS mine
    FROM public.chat_reactions r
    WHERE r.workspace_id=w AND r.thread_id=thread AND r.message_seq=message
    GROUP BY r.code
  ) reaction;
$$;

CREATE FUNCTION set_chat_reaction(w uuid, token_digest text, thread uuid, message integer, emoji text, enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  IF message IS NULL OR message<1 OR emoji IS NULL OR emoji NOT IN ('like','heart','celebrate') OR enabled IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid reaction';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE t.workspace_id=w AND t.id=thread FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  IF NOT EXISTS (SELECT FROM public.chat_messages m WHERE m.workspace_id=w AND m.thread_id=thread AND m.seq=message) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Message unavailable';
  END IF;
  IF enabled THEN
    INSERT INTO public.chat_reactions VALUES(w,thread,message,actor,emoji) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.chat_reactions r
      WHERE r.workspace_id=w AND r.thread_id=thread AND r.message_seq=message AND r.user_id=actor AND r.code=emoji;
  END IF;
  IF FOUND THEN
    UPDATE public.chat_threads SET updated_at=clock_timestamp() WHERE workspace_id=w AND id=thread;
  END IF;
  RETURN public.chat_message_reactions(w,thread,message,actor);
END $$;

CREATE OR REPLACE FUNCTION read_chat_thread(w uuid, token_digest text, thread uuid, before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        details jsonb; page jsonb;
BEGIN
  SELECT jsonb_build_object(
    'id',c.id,'title',c.title,'is_group',c.is_group,'project_id',c.project_id,
    'participants',CASE WHEN c.project_id IS NOT NULL THEN public.chat_project_people(w,c.project_id)
    ELSE (
      SELECT jsonb_agg(i.name ORDER BY i.name,i.id) FROM public.chat_participants p
      JOIN public.identities i ON i.id=p.user_id AND i.enabled
      JOIN public.memberships m ON m.workspace_id=w AND m.user_id=i.id AND m.active
      WHERE p.workspace_id=w AND p.thread_id=thread AND p.left_at IS NULL
    ) END
  ) INTO details FROM public.chat_visible_threads(w,actor) c WHERE c.id=thread;
  IF details IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Conversation unavailable'; END IF;
  SELECT coalesce(jsonb_agg(to_jsonb(m) || CASE WHEN reaction.items='[]'::jsonb THEN '{}'::jsonb
    ELSE jsonb_build_object('reactions',reaction.items) END ORDER BY m.seq DESC),'[]'::jsonb) INTO page
  FROM (
    SELECT msg.seq,msg.body,msg.sent_at,i.name AS author,msg.author_id=actor AS own
    FROM public.chat_messages msg JOIN public.identities i ON i.id=msg.author_id
    WHERE msg.workspace_id=w AND msg.thread_id=thread AND (before_seq IS NULL OR msg.seq<before_seq)
    ORDER BY msg.seq DESC LIMIT 51
  ) m
  CROSS JOIN LATERAL (SELECT public.chat_message_reactions(w,thread,m.seq,actor) AS items) reaction;
  RETURN jsonb_build_object('thread',details,'messages',page);
END $$;

REVOKE ALL ON FUNCTION chat_message_reactions(uuid,uuid,integer,uuid),set_chat_reaction(uuid,text,uuid,integer,text,boolean) FROM PUBLIC;
