ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
  ADD CHECK (module IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks'));
ALTER TABLE workspace_module_delegations
  DROP CONSTRAINT workspace_module_delegations_module_check,
  ADD CHECK (module IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks'));

ALTER TABLE workspace_module_changes
  DROP CONSTRAINT workspace_module_changes_module_check,
  ADD CHECK (module IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks'));

CREATE OR REPLACE FUNCTION change_workspace_module(target uuid, session_digest text, feature text,
  next_enabled boolean, expected_revision integer)
RETURNS TABLE(module text,enabled boolean,revision integer,can_enable boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        previous public.workspace_module_changes%ROWTYPE;
        current_revision integer;
        current_enabled boolean;
        available boolean;
BEGIN
  IF feature IS NULL OR feature NOT IN ('calendar','chat','finance','meetings','notes','projects','storage','tasks') OR next_enabled IS NULL
     OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace module change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=actor AND d.module=feature
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp()) FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace module administration denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT EXISTS (SELECT FROM public.workspace_modules m
    WHERE m.workspace_id=target AND m.module=feature) INTO current_enabled;
  SELECT * INTO previous FROM public.workspace_module_changes h
    WHERE h.workspace_id=target AND h.module=feature ORDER BY h.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  available := public.workspace_module_can_enable(target,feature);
  IF current_enabled=next_enabled AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND previous.actor_id=actor AND previous.enabled=next_enabled
  )) THEN
    RETURN QUERY SELECT feature,current_enabled,current_revision,available;
    RETURN;
  END IF;
  IF expected_revision<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace module revision changed';
  END IF;
  IF next_enabled AND NOT available THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace module dependency unavailable';
  END IF;
  IF next_enabled THEN
    INSERT INTO public.workspace_modules(workspace_id,module) VALUES(target,feature);
  ELSE
    DELETE FROM public.workspace_modules m WHERE m.workspace_id=target AND m.module=feature;
  END IF;
  INSERT INTO public.workspace_module_changes(workspace_id,module,revision,actor_id,enabled)
    VALUES(target,feature,current_revision+1,actor,next_enabled);
  RETURN QUERY SELECT feature,next_enabled,current_revision+1,available;
END $$;

CREATE TABLE chat_threads (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  creator_id uuid NOT NULL,
  title text CHECK (title IS NULL OR char_length(title) BETWEEN 1 AND 100),
  direct_key text,
  last_seq integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,direct_key),
  FOREIGN KEY (workspace_id,creator_id) REFERENCES memberships,
  CHECK ((title IS NULL) = (direct_key IS NOT NULL))
);

CREATE TABLE chat_participants (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  user_id uuid NOT NULL,
  read_seq integer NOT NULL DEFAULT 0 CHECK (read_seq>=0),
  left_at timestamptz,
  PRIMARY KEY (workspace_id,thread_id,user_id),
  FOREIGN KEY (workspace_id,thread_id) REFERENCES chat_threads,
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);
CREATE INDEX chat_participants_inbox ON chat_participants(workspace_id,user_id,thread_id) WHERE left_at IS NULL;

CREATE TABLE chat_messages (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  seq integer NOT NULL CHECK (seq>0),
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  author_id uuid NOT NULL,
  client_id uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000 AND btrim(body) <> ''),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,thread_id,seq),
  UNIQUE (workspace_id,id),
  UNIQUE (workspace_id,thread_id,author_id,client_id),
  FOREIGN KEY (workspace_id,thread_id,author_id) REFERENCES chat_participants
);

ALTER TABLE chat_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY own_chat_threads ON chat_threads TO CURRENT_USER USING (true);
ALTER TABLE chat_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_participants FORCE ROW LEVEL SECURITY;
CREATE POLICY own_chat_participants ON chat_participants TO CURRENT_USER USING (true);
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY own_chat_messages ON chat_messages TO CURRENT_USER USING (true);

CREATE FUNCTION chat_enabled(w uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.workspace_modules m WHERE m.workspace_id=w AND m.module='chat')
$$;

CREATE FUNCTION chat_actor(w uuid, token_digest text, record_activity boolean) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
BEGIN
  SELECT u.id INTO actor FROM public.active_session_user(token_digest,record_activity) u;
  IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT401', MESSAGE='Chat session required'; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(w::text,5321));
  IF public.active_workspace_member(actor,w) IS NOT TRUE
    OR public.chat_enabled(w) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Chat unavailable in workspace';
  END IF;
  RETURN actor;
END $$;

CREATE FUNCTION require_chat_participant(w uuid, thread uuid, actor uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.chat_participants p
    WHERE p.workspace_id=w AND p.thread_id=thread AND p.user_id=actor AND p.left_at IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Conversation unavailable';
  END IF;
END $$;

CREATE FUNCTION chat_thread_title(w uuid, thread uuid, title text, actor uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(title,(
    SELECT i.name FROM public.chat_participants p JOIN public.identities i ON i.id=p.user_id
    WHERE p.workspace_id=w AND p.thread_id=thread AND p.user_id<>actor
  ))
$$;

CREATE FUNCTION list_chat_threads(w uuid, token_digest text, before_thread uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  IF before_thread IS NOT NULL THEN PERFORM public.require_chat_participant(w,before_thread,actor); END IF;
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(t) ORDER BY t.updated_at DESC,t.id DESC)
    FROM (
      SELECT c.id,public.chat_thread_title(w,c.id,c.title,actor) AS title,
        c.title IS NOT NULL AS is_group,c.updated_at,c.last_seq,
        (SELECT count(*)::int FROM public.chat_messages msg WHERE msg.workspace_id=w
          AND msg.thread_id=c.id AND msg.seq>p.read_seq AND msg.author_id<>actor) AS unread
      FROM public.chat_participants p
      JOIN public.chat_threads c ON c.workspace_id=p.workspace_id AND c.id=p.thread_id
      WHERE p.workspace_id=w AND p.user_id=actor AND p.left_at IS NULL
        AND (before_thread IS NULL OR (c.updated_at,c.id)<(
          SELECT x.updated_at,x.id FROM public.chat_threads x WHERE x.workspace_id=w AND x.id=before_thread
        ))
      ORDER BY c.updated_at DESC,c.id DESC LIMIT 51
    ) t
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION list_chat_members(w uuid, token_digest text, search text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(person) ORDER BY person.name,person.id) FROM (
      SELECT i.id,i.name FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE m.workspace_id=w AND m.active AND i.enabled AND i.id<>actor
        AND position(lower(coalesce(search,'')) IN lower(i.name))>0
      ORDER BY i.name,i.id LIMIT 40
    ) person
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION create_chat_thread(w uuid, token_digest text, requested uuid, title text, peers uuid[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        roster uuid[]; key text; thread uuid;
BEGIN
  SELECT array_agg(DISTINCT member ORDER BY member) INTO roster FROM unnest(peers || actor) member;
  IF requested IS NULL OR peers IS NULL OR array_position(peers,NULL) IS NOT NULL
    OR cardinality(peers) NOT BETWEEN 1 AND 19 OR cardinality(roster)<>cardinality(peers)+1
    OR (title IS NULL AND cardinality(peers)<>1)
    OR (title IS NOT NULL AND char_length(btrim(title)) NOT BETWEEN 1 AND 100) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid conversation';
  END IF;
  IF title IS NULL THEN
    key := array_to_string(roster,',');
    SELECT t.id INTO thread FROM public.chat_threads t WHERE t.workspace_id=w AND t.direct_key=key;
    IF thread IS NOT NULL THEN
      PERFORM public.require_chat_participant(w,thread,actor);
      RETURN thread;
    END IF;
  END IF;
  IF EXISTS (
    SELECT FROM unnest(roster) member
    WHERE NOT public.active_workspace_member(member,w)
      OR NOT EXISTS (SELECT FROM public.identities i WHERE i.id=member AND i.enabled)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Participant unavailable'; END IF;
  INSERT INTO public.chat_threads(workspace_id,id,creator_id,title,direct_key)
  VALUES(w,requested,actor,btrim(title),key)
  ON CONFLICT DO NOTHING RETURNING id INTO thread;
  IF thread IS NOT NULL THEN
    INSERT INTO public.chat_participants(workspace_id,thread_id,user_id)
    SELECT w,thread,member FROM unnest(roster) member;
    RETURN thread;
  END IF;
  SELECT t.id INTO thread FROM public.chat_threads t
  WHERE t.workspace_id=w AND (t.direct_key=key OR
    (t.id=requested AND t.creator_id=actor AND t.title=btrim(create_chat_thread.title)
      AND roster=ARRAY(SELECT p.user_id FROM public.chat_participants p
        WHERE p.workspace_id=w AND p.thread_id=t.id ORDER BY p.user_id)));
  IF thread IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Conversation request conflicts'; END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  RETURN thread;
END $$;

CREATE FUNCTION read_chat_thread(w uuid, token_digest text, thread uuid, before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        details jsonb; page jsonb;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT jsonb_build_object(
    'id',c.id,'title',public.chat_thread_title(w,c.id,c.title,actor),'is_group',c.title IS NOT NULL,
    'participants',(
      SELECT jsonb_agg(i.name ORDER BY i.name,i.id) FROM public.chat_participants p
      JOIN public.identities i ON i.id=p.user_id
      WHERE p.workspace_id=w AND p.thread_id=thread AND p.left_at IS NULL
        AND public.active_workspace_member(p.user_id,w)
    ))
  INTO details FROM public.chat_threads c WHERE c.workspace_id=w AND c.id=thread;
  SELECT coalesce(jsonb_agg(to_jsonb(m) ORDER BY m.seq DESC),'[]'::jsonb) INTO page
  FROM (
    SELECT msg.seq,msg.body,msg.sent_at,i.name AS author,msg.author_id=actor AS own
    FROM public.chat_messages msg JOIN public.identities i ON i.id=msg.author_id
    WHERE msg.workspace_id=w AND msg.thread_id=thread AND (before_seq IS NULL OR msg.seq<before_seq)
    ORDER BY msg.seq DESC LIMIT 51
  ) m;
  RETURN jsonb_build_object('thread',details,'messages',page);
END $$;

CREATE FUNCTION send_chat_message(w uuid, token_digest text, thread uuid, client uuid, content text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        previous public.chat_messages%ROWTYPE; next_seq integer;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF client IS NULL OR content IS NULL OR char_length(content)>4000 OR btrim(content)='' THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid message';
  END IF;
  PERFORM 1 FROM public.chat_threads c WHERE c.workspace_id=w AND c.id=thread FOR UPDATE;
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT * INTO previous FROM public.chat_messages m
  WHERE m.workspace_id=w AND m.thread_id=thread AND m.author_id=actor AND m.client_id=client;
  IF FOUND THEN
    IF previous.body<>content THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Message retry conflicts'; END IF;
    RETURN previous.seq;
  END IF;
  IF NOT EXISTS (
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

CREATE FUNCTION mark_chat_read(w uuid, token_digest text, thread uuid, seen integer) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  IF seen IS NULL OR NOT EXISTS (SELECT FROM public.chat_messages m
    WHERE m.workspace_id=w AND m.thread_id=thread AND m.seq=seen)
    THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Message unavailable'; END IF;
  UPDATE public.chat_participants p SET read_seq=greatest(p.read_seq,seen)
  WHERE p.workspace_id=w AND p.thread_id=thread AND p.user_id=actor;
END $$;

CREATE FUNCTION leave_chat_group(w uuid, token_digest text, thread uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
BEGIN
  PERFORM 1 FROM public.chat_threads c JOIN public.chat_participants p
    ON p.workspace_id=c.workspace_id AND p.thread_id=c.id AND p.user_id=actor
    WHERE c.workspace_id=w AND c.id=thread AND c.title IS NOT NULL FOR UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Group unavailable';
  END IF;
  UPDATE public.chat_participants p SET left_at=coalesce(p.left_at,clock_timestamp())
  WHERE p.workspace_id=w AND p.thread_id=thread AND p.user_id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Group unavailable'; END IF;
END $$;

CREATE FUNCTION revoke_chat_membership() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.chat_participants p SET left_at=clock_timestamp()
    WHERE p.workspace_id=NEW.workspace_id AND p.user_id=NEW.user_id AND p.left_at IS NULL;
  RETURN NEW;
END $$;
CREATE TRIGGER revoke_chat_membership AFTER UPDATE OF revoked_at ON memberships
FOR EACH ROW WHEN (OLD.revoked_at IS NULL AND NEW.revoked_at IS NOT NULL)
EXECUTE FUNCTION revoke_chat_membership();

CREATE FUNCTION visible_chat_notices(w uuid)
RETURNS TABLE(id uuid,thread_id uuid,title text,occurred_at timestamptz,is_read boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT msg.id,c.id,public.chat_thread_title(w,c.id,c.title,p.user_id),msg.sent_at,msg.seq<=p.read_seq
  FROM public.chat_participants p
  JOIN public.chat_threads c ON c.workspace_id=p.workspace_id AND c.id=p.thread_id
  JOIN LATERAL (
    SELECT m.id,m.seq,m.sent_at FROM public.chat_messages m
    WHERE m.workspace_id=w AND m.thread_id=c.id AND m.author_id<>p.user_id
    ORDER BY m.seq DESC LIMIT 1
  ) msg ON true
  WHERE p.workspace_id=w AND p.user_id=public.app_user_id() AND p.left_at IS NULL
    AND public.permitted_workspace(w) AND public.chat_enabled(w)
$$;

CREATE FUNCTION acknowledge_chat_notice(w uuid, notice uuid, token_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE message record;
BEGIN
  SELECT m.thread_id,m.seq INTO message
  FROM public.chat_messages m JOIN public.chat_participants p
    ON p.workspace_id=m.workspace_id AND p.thread_id=m.thread_id
  WHERE m.workspace_id=w AND m.id=notice AND p.user_id=public.app_user_id() AND p.left_at IS NULL
    AND p.user_id<>m.author_id AND public.permitted_workspace(w) AND public.chat_enabled(w);
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.mark_chat_read(w,token_digest,message.thread_id,message.seq);
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION chat_enabled(uuid),chat_actor(uuid,text,boolean),require_chat_participant(uuid,uuid,uuid),
  chat_thread_title(uuid,uuid,text,uuid),list_chat_threads(uuid,text,uuid),list_chat_members(uuid,text,text),
  create_chat_thread(uuid,text,uuid,text,uuid[]),read_chat_thread(uuid,text,uuid,integer),
  send_chat_message(uuid,text,uuid,uuid,text),mark_chat_read(uuid,text,uuid,integer),
  leave_chat_group(uuid,text,uuid),revoke_chat_membership(),visible_chat_notices(uuid),
  acknowledge_chat_notice(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION chat_enabled(uuid),visible_chat_notices(uuid),acknowledge_chat_notice(uuid,uuid,text) TO dashboard_runtime;

