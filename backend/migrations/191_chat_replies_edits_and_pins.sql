ALTER TABLE chat_reactions DROP CONSTRAINT chat_reactions_code_check;
ALTER TABLE chat_reactions ADD CONSTRAINT chat_reactions_code_check
  CHECK (code IN ('like','heart','celebrate','laugh','wow','sad','thanks','eyes','done'));

ALTER TABLE chat_messages
  ADD COLUMN edited_at timestamptz,
  ADD COLUMN reply_to integer CHECK (reply_to<seq),
  ADD FOREIGN KEY (workspace_id,thread_id,reply_to) REFERENCES chat_messages(workspace_id,thread_id,seq);
-- Readers keep earlier pages. A change to a message that was already sent
-- tells them to read those pages again.
ALTER TABLE chat_threads ADD COLUMN content_revision integer NOT NULL DEFAULT 0;

CREATE TABLE chat_pins (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  message_seq integer NOT NULL,
  pinned_by uuid NOT NULL,
  pinned_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,thread_id,message_seq),
  FOREIGN KEY (workspace_id,thread_id,message_seq)
    REFERENCES chat_messages(workspace_id,thread_id,seq) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,pinned_by) REFERENCES memberships
);
ALTER TABLE chat_pins ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_pins FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_pins ON chat_pins TO CURRENT_USER USING (true);

-- A paused direct contact cannot be reached through an old message either.
CREATE TRIGGER chat_direct_edit_contact BEFORE UPDATE OF body ON chat_messages
FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_contact();
CREATE TRIGGER chat_direct_pin_contact BEFORE INSERT ON chat_pins
FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_contact();

CREATE OR REPLACE FUNCTION chat_message_reactions(w uuid, thread uuid, message integer, actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(to_jsonb(reaction) ORDER BY reaction.code),'[]'::jsonb) FROM (
    SELECT r.code,count(*)::int AS count,bool_or(r.user_id=actor) AS mine,
      coalesce((jsonb_agg(i.name ORDER BY i.name,i.id) FILTER (WHERE r.user_id<>actor)),'[]'::jsonb) AS people
    FROM public.chat_reactions r JOIN public.identities i ON i.id=r.user_id
    WHERE r.workspace_id=w AND r.thread_id=thread AND r.message_seq=message
    GROUP BY r.code
  ) reaction;
$$;

CREATE OR REPLACE FUNCTION set_chat_reaction(w uuid, token_digest text, thread uuid, message integer, emoji text, enabled boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  IF message IS NULL OR message<1 OR emoji IS NULL OR enabled IS NULL
    OR emoji NOT IN ('like','heart','celebrate','laugh','wow','sad','thanks','eyes','done') THEN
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

CREATE FUNCTION send_chat_message_with_reply(
  w uuid,token_digest text,thread uuid,client uuid,content text,recipients uuid[],files uuid[],
  link_kinds text[],link_ids uuid[],answered integer
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        existing public.chat_messages%ROWTYPE;
        sent integer;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread) FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT * INTO existing FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.author_id,m.client_id)=(w,thread,actor,client);
  IF FOUND THEN
    IF existing.reply_to IS DISTINCT FROM answered THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Message reply retry conflicts';
    END IF;
  ELSIF answered IS NOT NULL AND NOT EXISTS (SELECT FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,answered) AND m.moderated_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Answered message unavailable';
  END IF;
  sent := public.send_chat_message_with_links(w,token_digest,thread,client,content,recipients,files,link_kinds,link_ids);
  IF existing.seq IS NULL AND answered IS NOT NULL THEN
    UPDATE public.chat_messages m SET reply_to=answered WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,sent);
  END IF;
  RETURN sent;
END $$;

-- Locks the conversation and confirms that the actor wrote the message.
CREATE FUNCTION lock_own_chat_message(w uuid,actor uuid,thread uuid,message integer) RETURNS public.chat_messages
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE found public.chat_messages;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread) FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT * INTO found FROM public.chat_messages m
    WHERE (m.workspace_id,m.thread_id,m.seq,m.author_id)=(w,thread,message,actor);
  IF found.seq IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Message unavailable'; END IF;
  RETURN found;
END $$;

CREATE FUNCTION edit_chat_message(w uuid,token_digest text,thread uuid,message integer,content text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        current public.chat_messages;
BEGIN
  IF content IS NULL OR char_length(content)>4000 OR btrim(content)='' THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid message';
  END IF;
  current := public.lock_own_chat_message(w,actor,thread,message);
  IF current.moderated_at IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Message unavailable';
  END IF;
  IF current.body=content THEN RETURN; END IF;
  UPDATE public.chat_messages m SET body=content,edited_at=clock_timestamp()
    WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,message);
  UPDATE public.chat_threads t SET updated_at=clock_timestamp(),content_revision=t.content_revision+1
    WHERE (t.workspace_id,t.id)=(w,thread);
END $$;

-- The author can always take back a message, also when the contact is paused.
CREATE FUNCTION withdraw_chat_message(w uuid,token_digest text,thread uuid,message integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        current public.chat_messages;
BEGIN
  current := public.lock_own_chat_message(w,actor,thread,message);
  IF current.moderated_at IS NOT NULL THEN RETURN; END IF;
  UPDATE public.chat_messages m SET moderated_at=clock_timestamp(),moderated_by=actor
    WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,message);
  UPDATE public.chat_threads t SET updated_at=clock_timestamp(),content_revision=t.content_revision+1
    WHERE (t.workspace_id,t.id)=(w,thread);
END $$;

CREATE FUNCTION set_chat_pin(w uuid,token_digest text,thread uuid,message integer,pinned boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread) FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  IF pinned THEN
    IF NOT EXISTS (SELECT FROM public.chat_messages m
      WHERE (m.workspace_id,m.thread_id,m.seq)=(w,thread,message) AND m.moderated_at IS NULL) THEN
      RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Message unavailable';
    END IF;
    IF (SELECT count(*) FROM public.chat_pins p WHERE (p.workspace_id,p.thread_id)=(w,thread) AND p.message_seq<>message)>=20 THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Too many pinned messages';
    END IF;
    INSERT INTO public.chat_pins(workspace_id,thread_id,message_seq,pinned_by)
      VALUES(w,thread,message,actor) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.chat_pins p WHERE (p.workspace_id,p.thread_id,p.message_seq)=(w,thread,message);
  END IF;
  IF FOUND THEN
    UPDATE public.chat_threads SET updated_at=clock_timestamp() WHERE workspace_id=w AND id=thread;
  END IF;
END $$;

CREATE FUNCTION read_chat_with_details(w uuid,token_digest text,thread uuid,before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb := public.read_chat_with_people(w,token_digest,thread,before_seq);
        actor uuid := public.app_user_id();
        details jsonb;
BEGIN
  SELECT coalesce(jsonb_object_agg(m.seq,jsonb_strip_nulls(jsonb_build_object(
    'edited',CASE WHEN m.edited_at IS NOT NULL THEN true END,
    'mentions',(SELECT jsonb_agg(jsonb_build_object('id',i.id,'name',i.name) ORDER BY i.name,i.id)
      FROM public.chat_message_mentions n JOIN public.identities i ON i.id=n.recipient_id
      WHERE (n.workspace_id,n.thread_id,n.message_seq)=(w,thread,m.seq)),
    'reply',(SELECT CASE WHEN a.moderated_at IS NULL
        THEN jsonb_build_object('seq',a.seq,'author',i.name,'own',a.author_id=actor,'body',left(a.body,160))
        ELSE jsonb_build_object('seq',a.seq,'author',i.name,'own',a.author_id=actor,'removed',true) END
      FROM public.chat_messages a JOIN public.identities i ON i.id=a.author_id
      WHERE (a.workspace_id,a.thread_id,a.seq)=(w,thread,m.reply_to))))),'{}'::jsonb) INTO details
  FROM public.chat_messages m WHERE (m.workspace_id,m.thread_id)=(w,thread) AND m.moderated_at IS NULL
    AND m.seq IN (SELECT (item->>'seq')::integer FROM jsonb_array_elements(page->'messages') item);
  RETURN jsonb_build_object(
    'thread',(page->'thread')||jsonb_build_object(
      'content_revision',(SELECT t.content_revision FROM public.chat_threads t WHERE (t.workspace_id,t.id)=(w,thread)),
      'pins',coalesce((SELECT jsonb_agg(jsonb_build_object('seq',m.seq,'author',i.name,'body',left(m.body,160)) ORDER BY p.pinned_at DESC)
        FROM public.chat_pins p
        JOIN public.chat_messages m ON (m.workspace_id,m.thread_id,m.seq)=(p.workspace_id,p.thread_id,p.message_seq)
        JOIN public.identities i ON i.id=m.author_id
        WHERE (p.workspace_id,p.thread_id)=(w,thread) AND m.moderated_at IS NULL),'[]'::jsonb)),
    'messages',coalesce((SELECT jsonb_agg(item||coalesce(details->(item->>'seq'),'{}'::jsonb) ORDER BY position)
      FROM jsonb_array_elements(page->'messages') WITH ORDINALITY AS entries(item,position)),'[]'::jsonb));
END $$;

CREATE FUNCTION list_chat_with_mentions(w uuid,token_digest text,before_thread uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(item||CASE WHEN mentions.count>0
    THEN jsonb_build_object('mentions',mentions.count) ELSE '{}'::jsonb END ORDER BY position),'[]'::jsonb)
  FROM jsonb_array_elements(public.list_chat_with_previews(w,token_digest,before_thread))
    WITH ORDINALITY AS summaries(item,position)
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS count FROM public.chat_message_mentions n
    JOIN public.chat_messages m ON (m.workspace_id,m.thread_id,m.seq)=(n.workspace_id,n.thread_id,n.message_seq)
    LEFT JOIN public.chat_participants reader
      ON (reader.workspace_id,reader.thread_id,reader.user_id)=(n.workspace_id,n.thread_id,n.recipient_id)
    WHERE (n.workspace_id,n.recipient_id,n.thread_id)=(w,public.app_user_id(),(item->>'id')::uuid)
      AND m.moderated_at IS NULL AND n.message_seq>coalesce(reader.read_seq,0)
  ) mentions
$$;

CREATE FUNCTION search_chat_thread(w uuid,token_digest text,thread uuid,query text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF query IS NULL OR char_length(btrim(query)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid message search';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(entry) ORDER BY entry.seq DESC) FROM (
    SELECT m.seq,i.name AS author,m.author_id=actor AS own,m.sent_at,
      (CASE WHEN matched.position>40 THEN '…' ELSE '' END)||
        substring(m.body FROM greatest(1,matched.position-39) FOR 200) AS excerpt
    FROM public.chat_messages m JOIN public.identities i ON i.id=m.author_id
    CROSS JOIN LATERAL (VALUES (strpos(lower(m.body),lower(btrim(query))))) AS matched(position)
    WHERE (m.workspace_id,m.thread_id)=(w,thread) AND m.moderated_at IS NULL AND matched.position>0
    ORDER BY m.seq DESC LIMIT 30) entry),'[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION
  send_chat_message_with_reply(uuid,text,uuid,uuid,text,uuid[],uuid[],text[],uuid[],integer),
  lock_own_chat_message(uuid,uuid,uuid,integer),edit_chat_message(uuid,text,uuid,integer,text),
  withdraw_chat_message(uuid,text,uuid,integer),set_chat_pin(uuid,text,uuid,integer,boolean),
  read_chat_with_details(uuid,text,uuid,integer),list_chat_with_mentions(uuid,text,uuid),
  search_chat_thread(uuid,text,uuid,text) FROM PUBLIC;
