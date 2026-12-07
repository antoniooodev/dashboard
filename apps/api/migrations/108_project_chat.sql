ALTER TABLE chat_threads
  ALTER COLUMN creator_id DROP NOT NULL,
  ADD COLUMN project_id uuid,
  ADD UNIQUE (workspace_id,project_id),
  ADD FOREIGN KEY (workspace_id,project_id) REFERENCES projects(workspace_id,id),
  DROP CONSTRAINT chat_threads_check,
  ADD CONSTRAINT chat_thread_audience CHECK (
    (project_id IS NULL AND creator_id IS NOT NULL AND ((title IS NULL) = (direct_key IS NOT NULL)))
    OR (project_id IS NOT NULL AND creator_id IS NULL AND title IS NULL AND direct_key IS NULL)
  );

CREATE INDEX project_members_chat_lookup ON project_members(workspace_id,user_id,project_id);

CREATE OR REPLACE FUNCTION chat_actor(w uuid, token_digest text, record_activity boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
BEGIN
  SELECT u.id INTO actor FROM public.active_session_user(token_digest,record_activity) u;
  IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT401', MESSAGE='Chat session required'; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(w::text,5321));
  IF public.active_workspace_member(actor,w) IS NOT TRUE OR public.chat_enabled(w) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Chat unavailable in workspace';
  END IF;
  PERFORM set_config('app.user_id',actor::text,true),set_config('app.workspace_id',w::text,true);
  RETURN actor;
END $$;

CREATE FUNCTION chat_projects(w uuid, actor uuid) RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT p.id,p.name FROM public.projects p
  WHERE p.workspace_id=w AND public.permitted_workspace(w)
    AND public.workspace_module_enabled(w,'projects')
    AND (p.lead_id=actor OR EXISTS (
      SELECT FROM public.project_members member
      WHERE member.workspace_id=w AND member.project_id=p.id AND member.user_id=actor
    ))
$$;

CREATE FUNCTION provision_project_chat(w uuid, actor uuid) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  INSERT INTO public.chat_threads(workspace_id,id,project_id)
  SELECT w,gen_random_uuid(),project.id FROM public.chat_projects(w,actor) project
  WHERE NOT EXISTS (
    SELECT FROM public.chat_threads c WHERE c.workspace_id=w AND c.project_id=project.id
  )
  ORDER BY project.id
  ON CONFLICT (workspace_id,project_id) DO NOTHING
$$;

CREATE FUNCTION chat_visible_threads(w uuid, actor uuid)
RETURNS TABLE(id uuid,title text,project_id uuid,is_group boolean,updated_at timestamptz,last_seq integer,read_seq integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT c.id,public.chat_thread_title(w,c.id,c.title,actor),c.project_id,
    c.title IS NOT NULL,c.updated_at,c.last_seq,reader.read_seq
  FROM public.chat_participants reader JOIN public.chat_threads c
    ON c.workspace_id=reader.workspace_id AND c.id=reader.thread_id
  WHERE reader.workspace_id=w AND reader.user_id=actor AND reader.left_at IS NULL
    AND c.project_id IS NULL
  UNION ALL
  SELECT c.id,project.name,c.project_id,false,c.updated_at,c.last_seq,coalesce(reader.read_seq,0)
  FROM public.chat_projects(w,actor) project JOIN public.chat_threads c
    ON c.workspace_id=w AND c.project_id=project.id
  LEFT JOIN public.chat_participants reader
    ON reader.workspace_id=w AND reader.thread_id=c.id AND reader.user_id=actor
$$;

CREATE OR REPLACE FUNCTION require_chat_participant(w uuid, thread uuid, actor uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.chat_visible_threads(w,actor) c WHERE c.id=thread) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Conversation unavailable';
  END IF;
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
          AND msg.thread_id=c.id AND msg.seq>c.read_seq AND msg.author_id<>actor) AS unread
      FROM public.chat_visible_threads(w,actor) c
      WHERE before_thread IS NULL OR (c.updated_at,c.id)<(
        SELECT x.updated_at,x.id FROM public.chat_threads x WHERE x.workspace_id=w AND x.id=before_thread
      )
      ORDER BY c.updated_at DESC,c.id DESC LIMIT 51
    ) t
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION chat_project_people(w uuid, project uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(i.name ORDER BY i.name,i.id),'[]'::jsonb)
  FROM public.projects p
  CROSS JOIN LATERAL (
    SELECT p.lead_id AS user_id
    UNION
    SELECT r.user_id FROM public.project_members r WHERE r.workspace_id=w AND r.project_id=project
  ) roster
  JOIN public.identities i ON i.id=roster.user_id AND i.enabled
  JOIN public.memberships m ON m.workspace_id=w AND m.user_id=i.id AND m.active
  WHERE p.workspace_id=w AND p.id=project
$$;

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
  SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.seq DESC),'[]'::jsonb) INTO page
  FROM (
    SELECT msg.seq,msg.body,msg.sent_at,i.name AS author,msg.author_id=actor AS own
    FROM public.chat_messages msg JOIN public.identities i ON i.id=msg.author_id
    WHERE msg.workspace_id=w AND msg.thread_id=thread AND (before_seq IS NULL OR msg.seq<before_seq)
    ORDER BY msg.seq DESC LIMIT 51
  ) m;
  RETURN jsonb_build_object('thread',details,'messages',page);
END $$;

CREATE OR REPLACE FUNCTION send_chat_message(w uuid, token_digest text, thread uuid, client uuid, content text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        previous public.chat_messages%ROWTYPE; next_seq integer; project uuid;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF client IS NULL OR content IS NULL OR char_length(content)>4000 OR btrim(content)='' THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid message';
  END IF;
  SELECT c.project_id INTO project FROM public.chat_threads c WHERE c.workspace_id=w AND c.id=thread FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT * INTO previous FROM public.chat_messages m
  WHERE m.workspace_id=w AND m.thread_id=thread AND m.author_id=actor AND m.client_id=client;
  IF FOUND THEN
    IF previous.body<>content THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Message retry conflicts'; END IF;
    RETURN previous.seq;
  END IF;
  IF project IS NOT NULL THEN
    INSERT INTO public.chat_participants(workspace_id,thread_id,user_id) VALUES(w,thread,actor)
    ON CONFLICT (workspace_id,thread_id,user_id) DO NOTHING;
  ELSIF NOT EXISTS (
    SELECT FROM public.chat_participants p JOIN public.identities i ON i.id=p.user_id AND i.enabled
    WHERE p.workspace_id=w AND p.thread_id=thread AND p.user_id<>actor
      AND p.left_at IS NULL AND public.active_workspace_member(p.user_id,w)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='No active recipient'; END IF;
  UPDATE public.chat_threads SET last_seq=last_seq+1,updated_at=clock_timestamp()
    WHERE workspace_id=w AND id=thread RETURNING last_seq INTO next_seq;
  INSERT INTO public.chat_messages(workspace_id,thread_id,seq,author_id,client_id,body)
    VALUES(w,thread,next_seq,actor,client,content);
  RETURN next_seq;
END $$;

CREATE OR REPLACE FUNCTION mark_chat_read(w uuid, token_digest text, thread uuid, seen integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF seen IS NULL OR NOT EXISTS (SELECT FROM public.chat_messages m
    WHERE m.workspace_id=w AND m.thread_id=thread AND m.seq=seen)
    THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Message unavailable'; END IF;
  INSERT INTO public.chat_participants AS reader(workspace_id,thread_id,user_id,read_seq)
    VALUES(w,thread,actor,seen)
    ON CONFLICT (workspace_id,thread_id,user_id)
    DO UPDATE SET read_seq=greatest(reader.read_seq,excluded.read_seq);
END $$;

CREATE OR REPLACE FUNCTION visible_chat_notices(w uuid)
RETURNS TABLE(id uuid,thread_id uuid,title text,occurred_at timestamptz,is_read boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT msg.id,c.id,c.title,msg.sent_at,msg.seq<=c.read_seq
  FROM public.chat_visible_threads(w,public.app_user_id()) c
  JOIN LATERAL (
    SELECT m.id,m.seq,m.sent_at FROM public.chat_messages m
    WHERE m.workspace_id=w AND m.thread_id=c.id AND m.author_id<>public.app_user_id()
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
  WHERE m.workspace_id=w AND m.id=notice AND m.author_id<>public.app_user_id()
    AND public.permitted_workspace(w) AND public.chat_enabled(w);
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.mark_chat_read(w,token_digest,message.thread_id,message.seq);
  RETURN true;
END $$;

CREATE FUNCTION chat_event_revision(w uuid, token_digest text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.provision_project_chat(w,actor);
  RETURN (
    SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(state)::text,E'\n' ORDER BY state.id),''),'UTF8')),'hex')
    FROM (
      SELECT c.*, (SELECT max(e.revision) FROM public.project_team_events e
        WHERE e.workspace_id=w AND e.project_id=c.project_id) AS team_revision
      FROM public.chat_visible_threads(w,actor) c
    ) state
  );
END $$;

REVOKE ALL ON FUNCTION chat_projects(uuid,uuid),provision_project_chat(uuid,uuid),
  chat_visible_threads(uuid,uuid),chat_project_people(uuid,uuid),chat_event_revision(uuid,text) FROM PUBLIC;
