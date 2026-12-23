ALTER TABLE chat_messages
  ADD COLUMN moderated_at timestamptz,
  ADD COLUMN moderated_by uuid,
  ADD CHECK ((moderated_at IS NULL) = (moderated_by IS NULL)),
  ADD FOREIGN KEY (workspace_id,moderated_by) REFERENCES memberships;
ALTER TABLE chat_channels
  ADD COLUMN moderation_revision integer NOT NULL DEFAULT 0 CHECK (moderation_revision>=0);

CREATE FUNCTION moderate_chat_channel_message(w uuid, token_digest text, thread uuid, message integer)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  IF message IS NULL OR message<1 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid channel message';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t
    JOIN public.chat_channels c ON (c.workspace_id,c.thread_id)=(t.workspace_id,t.id)
    WHERE (t.workspace_id,t.id,t.creator_id)=(w,thread,actor) FOR UPDATE OF t;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Channel moderation unavailable'; END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM public.require_workspace_module_mfa(token_digest);
  UPDATE public.chat_messages m SET moderated_at=clock_timestamp(),moderated_by=actor
    WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,message) AND m.moderated_at IS NULL;
  IF FOUND THEN
    UPDATE public.chat_channels c SET moderation_revision=c.moderation_revision+1
      WHERE (c.workspace_id,c.thread_id)=(w,thread);
    UPDATE public.chat_threads t SET updated_at=clock_timestamp()
      WHERE (t.workspace_id,t.id)=(w,thread);
  ELSIF NOT EXISTS (SELECT FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,message)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Message unavailable'; END IF;
END $$;

CREATE OR REPLACE FUNCTION list_chat_threads(w uuid, token_digest text, before_thread uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.provision_project_chat(w,actor);
  IF before_thread IS NOT NULL THEN PERFORM public.require_chat_participant(w,before_thread,actor); END IF;
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.updated_at DESC,t.id DESC)
    FROM (
      SELECT c.id,c.title,c.project_id,c.is_group,c.updated_at,c.last_seq,
        (SELECT count(*)::int FROM public.chat_messages msg WHERE msg.workspace_id=w
          AND msg.thread_id=c.id AND msg.seq>c.read_seq AND msg.author_id<>actor AND msg.moderated_at IS NULL) AS unread
      FROM public.chat_visible_threads(w,actor) c
      WHERE before_thread IS NULL OR (c.updated_at,c.id)<(
        SELECT x.updated_at,x.id FROM public.chat_threads x WHERE x.workspace_id=w AND x.id=before_thread
      )
      ORDER BY c.updated_at DESC,c.id DESC LIMIT 51
    ) t
  ),'[]'::jsonb);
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
  SELECT coalesce(jsonb_agg((to_jsonb(m)-'removed') || CASE WHEN m.removed THEN '{"removed":true}'::jsonb
    WHEN reaction.items='[]'::jsonb THEN '{}'::jsonb
    ELSE jsonb_build_object('reactions',reaction.items) END ORDER BY m.seq DESC),'[]'::jsonb) INTO page
  FROM (
    SELECT msg.seq,CASE WHEN msg.moderated_at IS NULL THEN msg.body ELSE '' END AS body,
      msg.sent_at,i.name AS author,msg.author_id=actor AS own,msg.moderated_at IS NOT NULL AS removed
    FROM public.chat_messages msg JOIN public.identities i ON i.id=msg.author_id
    WHERE msg.workspace_id=w AND msg.thread_id=thread AND (before_seq IS NULL OR msg.seq<before_seq)
    ORDER BY msg.seq DESC LIMIT 51
  ) m
  CROSS JOIN LATERAL (SELECT CASE WHEN NOT m.removed THEN public.chat_message_reactions(w,thread,m.seq,actor) END AS items) reaction;
  RETURN jsonb_build_object('thread',details,'messages',page);
END $$;

CREATE OR REPLACE FUNCTION read_chat_with_channel(w uuid,session_digest text,thread uuid,before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb;
        current_moderation integer;
BEGIN
  PERFORM public.require_chat_participant(w,thread,public.chat_actor(w,session_digest,false));
  SELECT c.moderation_revision INTO current_moderation FROM public.chat_channels c
    WHERE (c.workspace_id,c.thread_id)=(w,thread) FOR SHARE;
  page := public.read_chat_thread(w,session_digest,thread,before_seq);
  IF current_moderation IS NOT NULL THEN
    page := jsonb_set(page,'{thread}',(page->'thread')||jsonb_build_object(
      'is_channel',true,'moderation_revision',current_moderation,'can_manage_channel',EXISTS (SELECT FROM public.chat_threads t
        WHERE (t.workspace_id,t.id,t.creator_id)=(w,thread,public.app_user_id()))
    ));
  END IF;
  RETURN page;
END $$;

CREATE OR REPLACE FUNCTION set_chat_reaction(w uuid, token_digest text, thread uuid, message integer, emoji text, enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  IF message IS NULL OR message<1 OR emoji IS NULL OR emoji NOT IN ('like','heart','celebrate') OR enabled IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid reaction';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE t.workspace_id=w AND t.id=thread FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  IF NOT EXISTS (SELECT FROM public.chat_messages m WHERE m.workspace_id=w AND m.thread_id=thread AND m.seq=message
    AND m.moderated_at IS NULL) THEN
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

CREATE OR REPLACE FUNCTION visible_chat_notices(w uuid)
RETURNS TABLE(id uuid,thread_id uuid,title text,occurred_at timestamptz,is_read boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT msg.id,c.id,c.title,msg.sent_at,msg.seq<=c.read_seq
  FROM public.chat_visible_threads(w,public.app_user_id()) c
  JOIN LATERAL (
    SELECT m.id,m.seq,m.sent_at FROM public.chat_messages m
    WHERE m.workspace_id=w AND m.thread_id=c.id AND m.author_id<>public.app_user_id()
      AND m.moderated_at IS NULL
    ORDER BY m.seq DESC LIMIT 1
  ) msg ON true
  WHERE public.permitted_workspace(w) AND public.chat_enabled(w)
$$;

CREATE OR REPLACE FUNCTION acknowledge_chat_notice(w uuid, notice uuid, token_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE message record;
BEGIN
  SELECT m.thread_id,m.seq INTO message
  FROM public.chat_messages m
  JOIN public.chat_visible_threads(w,public.app_user_id()) c ON c.id=m.thread_id
  WHERE m.workspace_id=w AND m.id=notice AND m.author_id<>public.app_user_id() AND m.moderated_at IS NULL
    AND public.permitted_workspace(w) AND public.chat_enabled(w);
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.mark_chat_read(w,token_digest,message.thread_id,message.seq);
  RETURN true;
END $$;

CREATE OR REPLACE FUNCTION visible_workspace_chat_notices(w uuid)
RETURNS TABLE(id uuid,thread_id uuid,title text,occurred_at timestamptz,is_read boolean,kind text,message_sequence integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  WITH mentions AS MATERIALIZED (
    SELECT msg.id,c.id AS thread_id,c.title,msg.sent_at AS occurred_at,msg.seq<=c.read_seq AS is_read,msg.seq
    FROM public.chat_message_mentions m
    JOIN public.chat_visible_threads(w,public.app_user_id()) c ON c.id=m.thread_id
    JOIN public.chat_messages msg ON (msg.workspace_id,msg.thread_id,msg.seq)=(m.workspace_id,m.thread_id,m.message_seq)
    WHERE m.workspace_id=w AND m.recipient_id=public.app_user_id() AND msg.moderated_at IS NULL
      AND public.permitted_workspace(w) AND public.chat_enabled(w)
  )
  SELECT n.id,n.thread_id,n.title,n.occurred_at,n.is_read,'chat_message',NULL::integer
    FROM public.visible_chat_notices(w) n
    WHERE NOT EXISTS (SELECT FROM mentions m WHERE m.id=n.id)
  UNION ALL
  SELECT m.id,m.thread_id,m.title,m.occurred_at,m.is_read,'chat_mention',m.seq FROM mentions m
$$;

CREATE OR REPLACE FUNCTION search_chat_messages(target uuid, query text, after_id uuid)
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
  WHERE m.moderated_at IS NULL AND public.permitted_workspace(target) AND public.chat_enabled(target)
    AND btrim(query)<>'' AND char_length(query)<=160 AND matched.position>0
    AND (after_id IS NULL OR m.id>after_id)
  ORDER BY m.id LIMIT 31
$$;

REVOKE ALL ON FUNCTION moderate_chat_channel_message(uuid,text,uuid,integer) FROM PUBLIC;
