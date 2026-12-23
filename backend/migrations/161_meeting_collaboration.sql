ALTER TABLE meetings ADD COLUMN e2ee boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION meeting_payload(target uuid, meeting uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('id',m.id,'title',e.title,'agenda',e.description,'project_id',e.project_id,
    'starts_at',e.starts_at,'ends_at',e.ends_at,'time_zone',e.time_zone,'state',CASE
      WHEN m.state IN ('scheduled','live') AND e.ends_at<=statement_timestamp() THEN 'ended' ELSE m.state END,
    'revision',m.revision,'e2ee',m.e2ee,'host',e.organizer_id=public.app_user_id(),'host_name',h.name,'access',CASE WHEN e.organizer_id=public.app_user_id() THEN 'admitted' ELSE p.access END,
    'response',CASE WHEN i.answered_schedule=e.schedule_revision THEN i.response ELSE 'pending' END,
    'rsvp_version',(i.version::bigint+e.schedule_revision-1+(i.invited_revision-1)::bigint*2147483648)::double precision,
    'participants',CASE WHEN e.organizer_id=public.app_user_id() THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',a.user_id,'name',n.name,'access',a.access) ORDER BY n.name,a.user_id)
      FROM public.meeting_participants a JOIN public.identities n ON n.id=a.user_id
      WHERE a.workspace_id=m.workspace_id AND a.meeting_id=m.id AND a.user_id<>e.organizer_id
        AND public.meeting_member_eligible(m.workspace_id,a.user_id,e.project_id)), '[]') END)
  FROM public.meetings m JOIN public.calendar_events e USING (workspace_id,id)
  JOIN public.identities h ON h.id=e.organizer_id
  JOIN public.meeting_participants p ON p.workspace_id=m.workspace_id AND p.meeting_id=m.id AND p.user_id=public.app_user_id()
  JOIN public.calendar_invitations i ON i.workspace_id=m.workspace_id AND i.event_id=m.id AND i.user_id=p.user_id
  WHERE m.workspace_id=target AND m.id=meeting AND public.permitted_workspace(target) AND public.meeting_enabled(target)
    AND public.meeting_member_eligible(target,p.user_id,e.project_id)
$$;

CREATE TABLE meeting_messages (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  id uuid NOT NULL,
  position integer NOT NULL CHECK (position>0),
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 2000),
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  hidden_at timestamptz,
  hidden_by uuid,
  PRIMARY KEY(workspace_id,meeting_id,id),
  UNIQUE(workspace_id,meeting_id,position),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY(workspace_id,author_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,hidden_by) REFERENCES memberships,
  CHECK ((hidden_at IS NULL)=(hidden_by IS NULL))
);

CREATE TABLE meeting_message_reactions (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  message_id uuid NOT NULL,
  user_id uuid NOT NULL,
  reaction text NOT NULL CHECK(reaction IN ('like','clap','heart')),
  PRIMARY KEY(workspace_id,meeting_id,message_id,user_id,reaction),
  FOREIGN KEY(workspace_id,meeting_id,message_id) REFERENCES meeting_messages ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships
);

CREATE TABLE meeting_minutes (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  summary text NOT NULL CHECK(length(summary)<=12000),
  decisions text NOT NULL CHECK(length(decisions)<=8000),
  note_id uuid,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,meeting_id),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES meetings,
  FOREIGN KEY(workspace_id,note_id) REFERENCES note_pages(workspace_id,id) ON DELETE SET NULL (note_id)
);

CREATE TABLE meeting_action_items (
  workspace_id uuid NOT NULL,
  meeting_id uuid NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 160),
  task_id uuid,
  added_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,meeting_id,id),
  FOREIGN KEY(workspace_id,meeting_id) REFERENCES meeting_minutes,
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks(workspace_id,id) ON DELETE SET NULL (task_id)
);

ALTER TABLE meeting_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_messages FORCE ROW LEVEL SECURITY;
CREATE POLICY meeting_messages_command ON meeting_messages TO CURRENT_USER USING (true);
ALTER TABLE meeting_message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_message_reactions FORCE ROW LEVEL SECURITY;
CREATE POLICY meeting_message_reactions_command ON meeting_message_reactions TO CURRENT_USER USING (true);
ALTER TABLE meeting_minutes ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_minutes FORCE ROW LEVEL SECURITY;
CREATE POLICY meeting_minutes_command ON meeting_minutes TO CURRENT_USER USING (true);
ALTER TABLE meeting_action_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE meeting_action_items FORCE ROW LEVEL SECURITY;
CREATE POLICY meeting_action_items_command ON meeting_action_items TO CURRENT_USER USING (true);

CREATE FUNCTION meeting_collaboration_host(target uuid,room uuid,live boolean,token_digest text)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); result boolean;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.meeting_enabled(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meetings unavailable';
  END IF;
  SELECT e.organizer_id=actor INTO result
  FROM public.meetings m JOIN public.calendar_events e USING(workspace_id,id)
  JOIN public.meeting_participants p ON (p.workspace_id,p.meeting_id,p.user_id)=(m.workspace_id,m.id,actor)
  JOIN public.calendar_invitations i ON (i.workspace_id,i.event_id,i.user_id)=(m.workspace_id,m.id,actor)
  WHERE (m.workspace_id,m.id)=(target,room) AND public.meeting_member_eligible(target,actor,e.project_id)
    AND (e.organizer_id=actor OR p.access='admitted') AND m.started_at IS NOT NULL AND NOT e.cancelled
    AND (NOT live OR (NOT m.e2ee AND m.state='live' AND e.ends_at>clock_timestamp() AND EXISTS(
      SELECT FROM public.meeting_room_sessions s
      WHERE (s.workspace_id,s.meeting_id,s.user_id)=(target,room,actor)
        AND s.session_digest=token_digest AND s.left_at IS NULL)));
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting collaboration unavailable'; END IF;
  RETURN result;
END $$;

CREATE FUNCTION read_meeting_messages(target uuid,room uuid,token_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE host boolean; result jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text || room::text,7342));
  host := public.meeting_collaboration_host(target,room,true,token_digest);
  SELECT coalesce(jsonb_agg(to_jsonb(messages) ORDER BY messages.position),'[]') INTO result
  FROM (
    SELECT m.id,m.position,m.body,m.sent_at,i.name AS author,coalesce((
      SELECT jsonb_agg(to_jsonb(r) ORDER BY r.reaction) FROM (
        SELECT e.reaction,count(*)::integer AS count,bool_or(e.user_id=public.app_user_id()) AS mine
        FROM public.meeting_message_reactions e
        WHERE (e.workspace_id,e.meeting_id,e.message_id)=(target,room,m.id)
        GROUP BY e.reaction
      ) r
    ),'[]') AS reactions
    FROM public.meeting_messages m JOIN public.identities i ON i.id=m.author_id
    WHERE (m.workspace_id,m.meeting_id)=(target,room) AND m.hidden_at IS NULL
    ORDER BY m.position DESC LIMIT 50
  ) messages;
  RETURN jsonb_build_object('items',result,'can_moderate',host);
END $$;

CREATE FUNCTION send_meeting_message(target uuid,room uuid,token_digest text,message uuid,content text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); prior public.meeting_messages%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  PERFORM public.meeting_collaboration_host(target,room,true,token_digest);
  SELECT * INTO prior FROM public.meeting_messages WHERE (workspace_id,meeting_id,id)=(target,room,message);
  IF FOUND THEN
    IF prior.author_id<>actor OR prior.body<>content THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting message identifier already used';
    END IF;
    RETURN;
  END IF;
  IF (SELECT count(*) FROM (
    SELECT 1 FROM public.meeting_messages WHERE (workspace_id,meeting_id,author_id)=(target,room,actor)
      AND sent_at>clock_timestamp()-interval '30 seconds' LIMIT 20
  ) recent)>=20 THEN RAISE EXCEPTION USING ERRCODE='PT429', MESSAGE='Meeting message rate limit'; END IF;
  INSERT INTO public.meeting_messages(workspace_id,meeting_id,id,position,author_id,body)
    SELECT target,room,message,coalesce(max(position),0)+1,actor,content
    FROM public.meeting_messages WHERE (workspace_id,meeting_id)=(target,room);
END $$;
CREATE INDEX meeting_messages_sender_recent ON meeting_messages(workspace_id,meeting_id,author_id,sent_at DESC);

CREATE FUNCTION react_to_meeting_message(target uuid,room uuid,token_digest text,message uuid,kind text,active boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  PERFORM public.meeting_collaboration_host(target,room,true,token_digest);
  IF NOT EXISTS(SELECT FROM public.meeting_messages m
    WHERE (m.workspace_id,m.meeting_id,m.id)=(target,room,message) AND m.hidden_at IS NULL)
    THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Message unavailable'; END IF;
  IF active THEN
    INSERT INTO public.meeting_message_reactions VALUES(target,room,message,actor,kind) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.meeting_message_reactions
      WHERE (workspace_id,meeting_id,message_id,user_id,reaction)=(target,room,message,actor,kind);
  END IF;
END $$;

CREATE FUNCTION hide_meeting_message(target uuid,room uuid,token_digest text,message uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_collaboration_host(target,room,true,token_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting host required';
  END IF;
  UPDATE public.meeting_messages SET hidden_at=clock_timestamp(),hidden_by=public.app_user_id()
    WHERE (workspace_id,meeting_id,id)=(target,room,message) AND hidden_at IS NULL;
END $$;

CREATE FUNCTION read_meeting_minutes(target uuid,room uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE host boolean; result jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text || room::text,7342));
  host := public.meeting_collaboration_host(target,room,false,NULL);
  SELECT jsonb_build_object('revision',m.revision,'summary',m.summary,'decisions',m.decisions,
    'note_id',(SELECT n.id FROM public.visible_note_pages n WHERE (n.workspace_id,n.id)=(m.workspace_id,m.note_id)),
    'actions',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'title',a.title,'converted',a.task_id IS NOT NULL,'task_id',CASE WHEN host THEN a.task_id END)
      ORDER BY a.added_at,a.id) FROM public.meeting_action_items a
      WHERE (a.workspace_id,a.meeting_id)=(target,room)),'[]'))
  INTO result FROM public.meeting_minutes m WHERE (m.workspace_id,m.meeting_id)=(target,room);
  RETURN coalesce(result,'{"revision":0,"summary":"","decisions":"","note_id":null,"actions":[]}') ||
    jsonb_build_object('can_edit',host);
END $$;

CREATE FUNCTION save_meeting_minutes(target uuid,room uuid,expected integer,summary_text text,decisions_text text,note uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_collaboration_host(target,room,false,NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting host required';
  END IF;
  SELECT m.revision INTO current_revision FROM public.meeting_minutes m WHERE (m.workspace_id,m.meeting_id)=(target,room);
  IF coalesce(current_revision,0)<>expected OR expected>=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting minutes revision changed';
  END IF;
  IF note IS NOT NULL AND NOT EXISTS (SELECT FROM public.visible_note_pages n WHERE (n.workspace_id,n.id)=(target,note) AND NOT n.archived)
    THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Note unavailable'; END IF;
  INSERT INTO public.meeting_minutes(workspace_id,meeting_id,revision,summary,decisions,note_id)
    VALUES(target,room,expected+1,summary_text,decisions_text,note)
  ON CONFLICT(workspace_id,meeting_id) DO UPDATE SET revision=excluded.revision,summary=excluded.summary,
    decisions=excluded.decisions,note_id=excluded.note_id,saved_at=clock_timestamp();
END $$;

CREATE FUNCTION add_meeting_action_item(target uuid,room uuid,item uuid,action_title text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE existing text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_collaboration_host(target,room,false,NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting host required';
  END IF;
  SELECT title INTO existing FROM public.meeting_action_items WHERE (workspace_id,meeting_id,id)=(target,room,item);
  IF FOUND THEN
    IF existing<>action_title THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Action identifier already used'; END IF;
    RETURN;
  END IF;
  IF NOT EXISTS (SELECT FROM public.meeting_minutes WHERE (workspace_id,meeting_id)=(target,room))
    OR (SELECT count(*) FROM public.meeting_action_items WHERE (workspace_id,meeting_id)=(target,room))>=100
    THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting minutes required or action limit reached'; END IF;
  INSERT INTO public.meeting_action_items(workspace_id,meeting_id,id,title) VALUES(target,room,item,action_title);
END $$;

CREATE FUNCTION lock_meeting_action_for_task(target uuid,room uuid,item uuid,project uuid,task_title text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE prior uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  IF NOT public.meeting_collaboration_host(target,room,false,NULL) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meeting host required';
  END IF;
  SELECT a.task_id INTO prior FROM public.meeting_action_items a
  JOIN public.calendar_events e ON (e.workspace_id,e.id)=(a.workspace_id,a.meeting_id)
  WHERE (a.workspace_id,a.meeting_id,a.id)=(target,room,item) AND e.project_id=project AND a.title=task_title;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Meeting action unavailable for this project'; END IF;
  RETURN prior;
END $$;

CREATE FUNCTION bind_meeting_action_task(target uuid,room uuid,item uuid,task uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE linked public.tasks%ROWTYPE;
BEGIN
  SELECT t.* INTO linked FROM public.tasks t WHERE (t.workspace_id,t.id,t.owner_id)=(target,task,public.app_user_id());
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Task unavailable'; END IF;
  PERFORM public.lock_meeting_action_for_task(target,room,item,linked.project_id,linked.title);
  UPDATE public.meeting_action_items SET task_id=task
    WHERE (workspace_id,meeting_id,id)=(target,room,item) AND task_id IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting action already converted'; END IF;
END $$;

REVOKE ALL ON FUNCTION meeting_collaboration_host(uuid,uuid,boolean,text),read_meeting_messages(uuid,uuid,text),
  send_meeting_message(uuid,uuid,text,uuid,text),react_to_meeting_message(uuid,uuid,text,uuid,text,boolean),
  hide_meeting_message(uuid,uuid,text,uuid),read_meeting_minutes(uuid,uuid),
  save_meeting_minutes(uuid,uuid,integer,text,text,uuid),add_meeting_action_item(uuid,uuid,uuid,text),
  lock_meeting_action_for_task(uuid,uuid,uuid,uuid,text),bind_meeting_action_task(uuid,uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_meeting_messages(uuid,uuid,text),send_meeting_message(uuid,uuid,text,uuid,text),
  react_to_meeting_message(uuid,uuid,text,uuid,text,boolean),hide_meeting_message(uuid,uuid,text,uuid),
  read_meeting_minutes(uuid,uuid),save_meeting_minutes(uuid,uuid,integer,text,text,uuid),
  add_meeting_action_item(uuid,uuid,uuid,text),lock_meeting_action_for_task(uuid,uuid,uuid,uuid,text),
  bind_meeting_action_task(uuid,uuid,uuid,uuid) TO dashboard_runtime;

CREATE FUNCTION enable_meeting_e2ee(target uuid,room uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT public.meeting_enabled(target) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Meetings unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || room::text,7342));
  UPDATE public.meetings m SET e2ee=true FROM public.calendar_events e
    WHERE (m.workspace_id,m.id)=(target,room) AND (e.workspace_id,e.id)=(target,room)
    AND e.organizer_id=public.app_user_id() AND m.state='scheduled' AND m.revision=1;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Meeting encryption mode is fixed'; END IF;
END $$;
REVOKE ALL ON FUNCTION enable_meeting_e2ee(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION enable_meeting_e2ee(uuid,uuid) TO dashboard_runtime;
