CREATE TABLE chat_channels (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  initial_members uuid[] NOT NULL CHECK (cardinality(initial_members) BETWEEN 1 AND 19),
  roster_revision integer NOT NULL DEFAULT 0 CHECK (roster_revision>=0),
  PRIMARY KEY(workspace_id,thread_id),
  FOREIGN KEY(workspace_id,thread_id) REFERENCES chat_threads(workspace_id,id)
);
CREATE TABLE chat_channel_membership_events (
  workspace_id uuid NOT NULL,
  thread_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  member_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  admitted boolean NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,thread_id,revision),
  FOREIGN KEY(workspace_id,thread_id) REFERENCES chat_channels,
  FOREIGN KEY(workspace_id,member_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE chat_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_channels FORCE ROW LEVEL SECURITY;
ALTER TABLE chat_channel_membership_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_channel_membership_events FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_channels ON chat_channels TO CURRENT_USER USING (true);
CREATE POLICY control_chat_channel_membership_events ON chat_channel_membership_events TO CURRENT_USER USING (true);

CREATE FUNCTION create_chat_channel(w uuid,session_digest text,requested uuid,label text,peers uuid[]) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,session_digest,true);
        roster uuid[];
        existing public.chat_channels%ROWTYPE;
BEGIN
  SELECT ARRAY(SELECT DISTINCT member FROM unnest(peers) AS member ORDER BY member) INTO roster;
  IF requested IS NULL OR peers IS NULL OR cardinality(peers) NOT BETWEEN 1 AND 19
    OR actor=ANY(peers) OR array_position(peers,NULL) IS NOT NULL OR cardinality(roster)<>cardinality(peers)
    OR label IS NULL OR char_length(btrim(label)) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid channel';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text||requested::text,9762));
  SELECT c.* INTO existing FROM public.chat_channels c
    JOIN public.chat_threads t ON (t.workspace_id,t.id)=(c.workspace_id,c.thread_id)
    WHERE (c.workspace_id,c.thread_id)=(w,requested) AND t.creator_id=actor AND t.title=btrim(label);
  IF FOUND AND existing.initial_members=roster THEN
    PERFORM public.require_chat_participant(w,requested,actor);
    RETURN requested;
  END IF;
  IF EXISTS (SELECT FROM unnest(roster) AS member
    WHERE public.active_workspace_member(member,w) IS NOT TRUE OR NOT EXISTS (
      SELECT FROM public.identities i WHERE i.id=member AND i.enabled
    )
  ) THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Channel member unavailable'; END IF;
  INSERT INTO public.chat_threads(workspace_id,id,creator_id,title)
    VALUES(w,requested,actor,btrim(label)) ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Channel request conflicts'; END IF;
  INSERT INTO public.chat_channels VALUES(w,requested,roster,0);
  INSERT INTO public.chat_participants(workspace_id,thread_id,user_id)
    SELECT w,requested,member FROM unnest(roster||actor) AS member;
  RETURN requested;
END $$;

CREATE FUNCTION list_chat_with_channels(w uuid,session_digest text,before_thread uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(item || CASE WHEN c.thread_id IS NOT NULL THEN '{"is_channel":true}'::jsonb
    ELSE '{}'::jsonb END ORDER BY position),'[]'::jsonb)
  FROM jsonb_array_elements(public.list_chat_threads(w,session_digest,before_thread)) WITH ORDINALITY AS summaries(item,position)
  LEFT JOIN public.chat_channels c ON c.workspace_id=w AND c.thread_id=(item->>'id')::uuid
$$;

CREATE FUNCTION read_chat_with_channel(w uuid,session_digest text,thread uuid,before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb := public.read_chat_thread(w,session_digest,thread,before_seq);
BEGIN
  IF EXISTS (SELECT FROM public.chat_channels c WHERE (c.workspace_id,c.thread_id)=(w,thread)) THEN
    page := jsonb_set(page,'{thread}',(page->'thread')||jsonb_build_object(
      'is_channel',true,'can_manage_channel',EXISTS (SELECT FROM public.chat_threads t
        WHERE (t.workspace_id,t.id,t.creator_id)=(w,thread,public.app_user_id()))
    ));
  END IF;
  RETURN page;
END $$;

CREATE FUNCTION channel_roster(w uuid,thread uuid,actor uuid) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE current_revision integer;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT c.roster_revision INTO current_revision FROM public.chat_channels c
    JOIN public.chat_threads t ON (t.workspace_id,t.id)=(c.workspace_id,c.thread_id)
    WHERE (c.workspace_id,c.thread_id,t.creator_id)=(w,thread,actor);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Channel administration unavailable'; END IF;
  RETURN jsonb_build_object('revision',current_revision,'items',coalesce((
    SELECT jsonb_agg(jsonb_build_object('id',i.id,'name',i.name) ORDER BY lower(i.name),i.id)
    FROM public.chat_participants p JOIN public.identities i ON i.id=p.user_id AND i.enabled
    JOIN public.memberships m ON (m.workspace_id,m.user_id)=(w,i.id) AND m.active
    WHERE (p.workspace_id,p.thread_id)=(w,thread) AND p.left_at IS NULL AND p.user_id<>actor
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION read_chat_channel_roster(w uuid,session_digest text,thread uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.channel_roster(w,thread,public.chat_actor(w,session_digest,false))
$$;

CREATE FUNCTION change_chat_channel_roster(w uuid,session_digest text,thread uuid,member uuid,admit boolean,expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,session_digest,true);
        current_revision integer;
        admitted boolean;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM 1 FROM public.chat_threads t WHERE (t.workspace_id,t.id,t.creator_id)=(w,thread,actor) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Channel administration unavailable'; END IF;
  SELECT c.roster_revision INTO current_revision FROM public.chat_channels c WHERE (c.workspace_id,c.thread_id)=(w,thread);
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Channel unavailable'; END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF member IS NULL OR member=actor OR admit IS NULL OR expected IS NULL OR expected<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid channel member change';
  END IF;
  IF NOT EXISTS (SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id AND i.enabled
    WHERE (m.workspace_id,m.user_id)=(w,member) AND m.active
  ) THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Channel member unavailable'; END IF;
  SELECT EXISTS (SELECT FROM public.chat_participants p
    WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,member) AND p.left_at IS NULL) INTO admitted;
  IF admitted=admit AND (expected=current_revision OR (current_revision-expected=1 AND EXISTS (
    SELECT FROM public.chat_channel_membership_events e
    WHERE (e.workspace_id,e.thread_id,e.revision,e.actor_id,e.member_id,e.admitted)=(w,thread,current_revision,actor,member,admit)
  ))) THEN RETURN public.channel_roster(w,thread,actor); END IF;
  IF expected<>current_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Channel membership changed';
  END IF;
  IF admit THEN
    IF (SELECT count(*) FROM public.chat_participants p WHERE (p.workspace_id,p.thread_id)=(w,thread)
      AND p.left_at IS NULL AND public.active_workspace_member(p.user_id,w))>=20 THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Channel member limit reached';
    END IF;
    INSERT INTO public.chat_participants(workspace_id,thread_id,user_id) VALUES(w,thread,member)
      ON CONFLICT(workspace_id,thread_id,user_id) DO UPDATE SET left_at=NULL;
  ELSE
    UPDATE public.chat_participants p SET left_at=clock_timestamp()
      WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,member);
  END IF;
  UPDATE public.chat_channels c SET roster_revision=current_revision+1 WHERE (c.workspace_id,c.thread_id)=(w,thread);
  UPDATE public.chat_threads t SET updated_at=clock_timestamp() WHERE (t.workspace_id,t.id)=(w,thread);
  INSERT INTO public.chat_channel_membership_events(workspace_id,thread_id,revision,member_id,actor_id,admitted)
    VALUES(w,thread,current_revision+1,member,actor,admit);
  RETURN public.channel_roster(w,thread,actor);
END $$;

CREATE OR REPLACE FUNCTION leave_chat_group(w uuid, token_digest text, thread uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        revision integer;
BEGIN
  PERFORM 1 FROM public.chat_threads c JOIN public.chat_participants p
    ON p.workspace_id=c.workspace_id AND p.thread_id=c.id AND p.user_id=actor
    WHERE c.workspace_id=w AND c.id=thread AND c.title IS NOT NULL FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Group unavailable'; END IF;
  IF EXISTS (SELECT FROM public.chat_channels c JOIN public.chat_threads t
    ON (t.workspace_id,t.id)=(c.workspace_id,c.thread_id)
    WHERE (c.workspace_id,c.thread_id,t.creator_id)=(w,thread,actor)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Channel owner cannot leave'; END IF;
  UPDATE public.chat_participants p SET left_at=clock_timestamp()
    WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,actor) AND p.left_at IS NULL;
  IF FOUND THEN
    UPDATE public.chat_channels c SET roster_revision=c.roster_revision+1
      WHERE (c.workspace_id,c.thread_id)=(w,thread) RETURNING c.roster_revision INTO revision;
    IF FOUND THEN
      UPDATE public.chat_threads t SET updated_at=clock_timestamp() WHERE (t.workspace_id,t.id)=(w,thread);
      INSERT INTO public.chat_channel_membership_events(workspace_id,thread_id,revision,member_id,actor_id,admitted)
        VALUES(w,thread,revision,actor,actor,false);
    END IF;
  END IF;
END $$;

REVOKE ALL ON FUNCTION create_chat_channel(uuid,text,uuid,text,uuid[]),
  list_chat_with_channels(uuid,text,uuid),read_chat_with_channel(uuid,text,uuid,integer),
  channel_roster(uuid,uuid,uuid),read_chat_channel_roster(uuid,text,uuid),
  change_chat_channel_roster(uuid,text,uuid,uuid,boolean,integer) FROM PUBLIC;
