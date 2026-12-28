-- Calls between the people of a conversation. The media service holds the
-- sound and the video. The database knows who is called, who answered and
-- when it ended.
CREATE TABLE calls (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  thread_id uuid NOT NULL,
  caller_id uuid NOT NULL,
  video boolean NOT NULL,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- When somebody else answered.
  answered_at timestamptz,
  ended_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,thread_id) REFERENCES chat_threads,
  FOREIGN KEY (workspace_id,caller_id) REFERENCES memberships
);
CREATE UNIQUE INDEX one_call_in_a_conversation ON calls(workspace_id,thread_id) WHERE ended_at IS NULL;
CREATE INDEX conversation_calls ON calls(workspace_id,thread_id,started_at DESC);

CREATE TABLE call_people (
  workspace_id uuid NOT NULL,
  call_id uuid NOT NULL,
  user_id uuid NOT NULL,
  state text NOT NULL CHECK (state IN ('ringing','joined','left','declined','missed')),
  rings_until timestamptz,
  -- The participant of the media service, in the browser session that answered.
  media_id uuid,
  session_digest text,
  -- The gateway confirms the connection while it lasts.
  seen_at timestamptz,
  notice_id uuid NOT NULL DEFAULT gen_random_uuid(),
  read_at timestamptz,
  PRIMARY KEY (workspace_id,call_id,user_id),
  FOREIGN KEY (workspace_id,call_id) REFERENCES calls ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships,
  CHECK ((state='ringing')=(rings_until IS NOT NULL)),
  CHECK ((state='joined')=(media_id IS NOT NULL)),
  CHECK ((media_id IS NULL)=(session_digest IS NULL) AND (media_id IS NULL)=(seen_at IS NULL))
);
CREATE UNIQUE INDEX call_media ON call_people(media_id);
CREATE INDEX calls_of_a_person ON call_people(workspace_id,user_id,state);

ALTER TABLE calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE calls FORCE ROW LEVEL SECURITY;
CREATE POLICY control_calls ON calls TO CURRENT_USER USING (true);
ALTER TABLE call_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE call_people FORCE ROW LEVEL SECURITY;
CREATE POLICY control_call_people ON call_people TO CURRENT_USER USING (true);

-- Ends what nobody waits for any more: ringing that got no answer, browsers
-- that went away, and calls with nobody in them or with one person left.
CREATE FUNCTION settle_calls(w uuid) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE moment timestamptz := clock_timestamp();
BEGIN
  IF NOT EXISTS (SELECT FROM public.calls c WHERE c.workspace_id=w AND c.ended_at IS NULL) THEN RETURN; END IF;
  UPDATE public.call_people p SET state='missed',rings_until=NULL
    WHERE p.workspace_id=w AND p.state='ringing' AND p.rings_until<=moment;
  UPDATE public.call_people p SET state='left',media_id=NULL,session_digest=NULL,seen_at=NULL
    WHERE p.workspace_id=w AND p.state='joined' AND p.seen_at<=moment-interval '40 seconds';
  UPDATE public.calls c SET ended_at=moment WHERE c.workspace_id=w AND c.ended_at IS NULL AND (
    SELECT count(*)<2 OR count(p.media_id)=0 FROM public.call_people p
    WHERE (p.workspace_id,p.call_id)=(w,c.id) AND p.state IN ('ringing','joined')
  );
  -- Whoever was still called missed it. Whoever was still there leaves.
  UPDATE public.call_people p SET state=CASE p.state WHEN 'ringing' THEN 'missed' ELSE 'left' END,
      rings_until=NULL,media_id=NULL,session_digest=NULL,seen_at=NULL
    FROM public.calls c WHERE (c.workspace_id,c.id)=(p.workspace_id,p.call_id) AND c.workspace_id=w
      AND c.ended_at IS NOT NULL AND p.state IN ('ringing','joined');
END $$;

CREATE FUNCTION call_actor(w uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(w) IS NOT TRUE OR public.chat_enabled(w) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Calls unavailable';
  END IF;
  RETURN public.app_user_id();
END $$;

-- Everybody who can read the conversation now.
CREATE FUNCTION call_audience(w uuid,thread uuid) RETURNS SETOF uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT m.user_id FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
  JOIN public.chat_threads t ON (t.workspace_id,t.id)=(w,thread)
  WHERE m.workspace_id=w AND m.active AND i.enabled AND CASE WHEN t.project_id IS NULL
    THEN EXISTS (SELECT FROM public.chat_participants p
      WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,m.user_id) AND p.left_at IS NULL)
    ELSE EXISTS (SELECT FROM public.projects p WHERE (p.workspace_id,p.id,p.lead_id)=(w,t.project_id,m.user_id))
      OR EXISTS (SELECT FROM public.project_members p WHERE (p.workspace_id,p.project_id,p.user_id)=(w,t.project_id,m.user_id)) END
$$;

CREATE FUNCTION enter_call(w uuid,call uuid,actor uuid,token_digest text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE media uuid := gen_random_uuid();
BEGIN
  -- One person sits in one call at a time, in one browser.
  UPDATE public.call_people p SET state='left',media_id=NULL,session_digest=NULL,seen_at=NULL
    WHERE p.workspace_id=w AND p.user_id=actor AND p.state='joined' AND p.call_id<>call;
  UPDATE public.call_people p SET state='joined',rings_until=NULL,media_id=media,session_digest=token_digest,
    seen_at=clock_timestamp(),read_at=coalesce(p.read_at,clock_timestamp())
    WHERE (p.workspace_id,p.call_id,p.user_id)=(w,call,actor);
  UPDATE public.calls c SET answered_at=coalesce(c.answered_at,clock_timestamp())
    WHERE (c.workspace_id,c.id)=(w,call) AND c.caller_id<>actor;
  RETURN media;
END $$;

-- Calls the others, or joins the call that the conversation already has.
CREATE FUNCTION start_call(w uuid,token_digest text,thread uuid,call uuid,with_video boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.call_actor(w);
        others uuid[];
        going uuid;
        contact uuid;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,24517));
  PERFORM public.settle_calls(w);
  SELECT c.id INTO going FROM public.calls c WHERE (c.workspace_id,c.thread_id)=(w,thread) AND c.ended_at IS NULL;
  contact := public.chat_direct_contact(w,thread,actor);
  IF contact IS NOT NULL AND public.chat_contact_is_blocked(w,actor,contact) THEN
    RAISE EXCEPTION USING ERRCODE='PT423',MESSAGE='Direct contact unavailable';
  END IF;
  IF going IS NULL THEN
    SELECT array_agg(person) INTO others FROM public.call_audience(w,thread) person WHERE person<>actor;
    IF others IS NULL OR cardinality(others)>19 THEN
      RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='The conversation is too large for a call';
    END IF;
    going := call;
    INSERT INTO public.calls(workspace_id,id,thread_id,caller_id,video) VALUES (w,call,thread,actor,with_video);
    INSERT INTO public.call_people(workspace_id,call_id,user_id,state,rings_until)
      SELECT w,call,person,'ringing',clock_timestamp()+interval '45 seconds' FROM unnest(others||actor) person;
  ELSE
    INSERT INTO public.call_people(workspace_id,call_id,user_id,state) VALUES (w,going,actor,'missed') ON CONFLICT DO NOTHING;
  END IF;
  RETURN jsonb_build_object('id',going,'media_id',public.enter_call(w,going,actor,token_digest));
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Call request conflicts';
END $$;

CREATE FUNCTION join_call(w uuid,token_digest text,call uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.call_actor(w);
        thread uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,24517));
  PERFORM public.settle_calls(w);
  SELECT c.thread_id INTO thread FROM public.calls c WHERE (c.workspace_id,c.id)=(w,call) AND c.ended_at IS NULL;
  IF thread IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='The call ended'; END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  INSERT INTO public.call_people(workspace_id,call_id,user_id,state) VALUES (w,call,actor,'missed') ON CONFLICT DO NOTHING;
  RETURN public.enter_call(w,call,actor,token_digest);
END $$;

-- Declines, or hangs up. Returns whether the call ended for everybody.
CREATE FUNCTION leave_call(w uuid,call uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.call_actor(w);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,24517));
  UPDATE public.call_people p SET state=CASE p.state WHEN 'ringing' THEN 'declined' ELSE 'left' END,rings_until=NULL,
      media_id=NULL,session_digest=NULL,seen_at=NULL,read_at=coalesce(p.read_at,clock_timestamp())
    WHERE (p.workspace_id,p.call_id,p.user_id)=(w,call,actor) AND p.state IN ('ringing','joined');
  PERFORM public.settle_calls(w);
  RETURN EXISTS (SELECT FROM public.calls c WHERE (c.workspace_id,c.id)=(w,call) AND c.ended_at IS NOT NULL);
END $$;

CREATE FUNCTION call_payload(w uuid,call uuid,actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('id',c.id,'thread_id',c.thread_id,'title',t.title,'group',t.is_group OR t.project_id IS NOT NULL,
    'project_id',t.project_id,'video',c.video,'started_at',c.started_at,'answered_at',c.answered_at,'ended_at',c.ended_at,
    'own',c.caller_id=actor,'caller',public.person_summary(c.caller_id),
    'state',(SELECT p.state FROM public.call_people p WHERE (p.workspace_id,p.call_id,p.user_id)=(w,c.id,actor)),
    'people',(SELECT jsonb_agg(public.person_summary(p.user_id)||jsonb_build_object('state',p.state)
      ||CASE WHEN p.media_id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('media',p.media_id) END ORDER BY i.name,i.id)
      FROM public.call_people p JOIN public.identities i ON i.id=p.user_id WHERE (p.workspace_id,p.call_id)=(w,c.id)))
  FROM public.calls c JOIN public.chat_visible_threads(w,actor) t ON t.id=c.thread_id
  WHERE (c.workspace_id,c.id)=(w,call)
$$;

-- The calls that go on around this person, or the past ones of a conversation.
CREATE FUNCTION read_calls(w uuid,thread uuid) RETURNS SETOF jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.call_actor(w);
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,24517));
  PERFORM public.settle_calls(w);
  IF thread IS NOT NULL THEN PERFORM public.require_chat_participant(w,thread,actor); END IF;
  RETURN QUERY SELECT public.call_payload(w,c.id,actor) FROM public.calls c
    JOIN public.chat_visible_threads(w,actor) t ON t.id=c.thread_id
    WHERE c.workspace_id=w AND CASE WHEN thread IS NULL THEN c.ended_at IS NULL ELSE c.thread_id=thread AND c.ended_at IS NOT NULL END
    ORDER BY c.started_at DESC LIMIT 50;
END $$;

CREATE FUNCTION call_media_allowed(call uuid,media uuid,token_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET app.user_id='' SET app.workspace_id='' AS $$
DECLARE entry record;
BEGIN
  SELECT p.workspace_id,p.user_id,c.thread_id INTO entry FROM public.call_people p
    JOIN public.calls c ON (c.workspace_id,c.id)=(p.workspace_id,p.call_id)
    JOIN public.sessions s ON s.digest=p.session_digest AND s.user_id=p.user_id
    WHERE p.media_id=media AND p.call_id=call AND p.session_digest=token_digest AND p.state='joined' AND c.ended_at IS NULL
      AND s.expires_at>statement_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM set_config('app.user_id',entry.user_id::text,true),set_config('app.workspace_id',entry.workspace_id::text,true);
  IF public.permitted_workspace(entry.workspace_id) IS NOT TRUE OR public.chat_enabled(entry.workspace_id) IS NOT TRUE
    OR NOT EXISTS (SELECT FROM public.chat_visible_threads(entry.workspace_id,entry.user_id) t WHERE t.id=entry.thread_id) THEN
    RETURN false;
  END IF;
  UPDATE public.call_people p SET seen_at=clock_timestamp()
    WHERE p.media_id=media AND p.seen_at<clock_timestamp()-interval '10 seconds';
  RETURN true;
END $$;

CREATE FUNCTION visible_missed_calls(w uuid)
RETURNS TABLE(id uuid,thread_id uuid,title text,occurred_at timestamptz,is_read boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT p.notice_id,c.thread_id,i.name,c.started_at,p.read_at IS NOT NULL
  FROM public.call_people p JOIN public.calls c ON (c.workspace_id,c.id)=(p.workspace_id,p.call_id)
  JOIN public.identities i ON i.id=c.caller_id
  JOIN public.chat_visible_threads(w,public.app_user_id()) t ON t.id=c.thread_id
  WHERE p.workspace_id=w AND p.user_id=public.app_user_id() AND p.state='missed' AND c.caller_id<>p.user_id
    AND public.permitted_workspace(w) AND public.chat_enabled(w)
$$;
CREATE FUNCTION acknowledge_missed_call(w uuid,notice uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.call_actor(w);
BEGIN
  UPDATE public.call_people p SET read_at=coalesce(p.read_at,clock_timestamp())
    WHERE (p.workspace_id,p.user_id,p.notice_id,p.state)=(w,actor,notice,'missed');
  RETURN FOUND;
END $$;

-- The stream of the messages also tells the pages when somebody calls.
CREATE OR REPLACE FUNCTION chat_event_revision(w uuid, token_digest text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.provision_project_chat(w,actor);
  RETURN (
    SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(state)::text,E'\n' ORDER BY state.id),'')
      -- Files that people send show up at once as well.
      ||coalesce((SELECT max(coalesce(f.answered_at,f.sent_at))::text||count(*)::text FROM public.file_transfers f
        WHERE f.workspace_id=w AND actor IN (f.sender_id,f.recipient_id)),''),'UTF8')),'hex')
    FROM (
      SELECT c.*, (SELECT max(e.revision) FROM public.project_team_events e
        WHERE e.workspace_id=w AND e.project_id=c.project_id) AS team_revision,
        CASE WHEN NOT c.is_group AND c.project_id IS NULL THEN
          public.chat_direct_contact_state(w,actor,public.chat_direct_contact(w,c.id,actor))
        END AS contact_state,
        (SELECT string_agg(concat_ws(':',p.user_id,p.state,p.rings_until<=clock_timestamp(),p.media_id),',' ORDER BY p.user_id)
          FROM public.calls call JOIN public.call_people p ON (p.workspace_id,p.call_id)=(call.workspace_id,call.id)
          WHERE (call.workspace_id,call.thread_id)=(w,c.id) AND call.ended_at IS NULL) AS call_state
      FROM public.chat_visible_threads(w,actor) c
    ) state
  );
END $$;

REVOKE ALL ON FUNCTION settle_calls(uuid),call_actor(uuid),call_audience(uuid,uuid),enter_call(uuid,uuid,uuid,text),
  call_payload(uuid,uuid,uuid),start_call(uuid,text,uuid,uuid,boolean),join_call(uuid,text,uuid),leave_call(uuid,uuid),
  read_calls(uuid,uuid),call_media_allowed(uuid,uuid,text),visible_missed_calls(uuid),acknowledge_missed_call(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION start_call(uuid,text,uuid,uuid,boolean),join_call(uuid,text,uuid),leave_call(uuid,uuid),
  read_calls(uuid,uuid),call_media_allowed(uuid,uuid,text),visible_missed_calls(uuid),acknowledge_missed_call(uuid,uuid) TO dashboard_runtime;
