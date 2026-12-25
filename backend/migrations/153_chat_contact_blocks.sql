CREATE TABLE chat_contact_blocks (
  workspace_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  contact_id uuid NOT NULL CHECK (owner_id<>contact_id),
  revision integer NOT NULL CHECK (revision>0),
  blocked boolean NOT NULL,
  PRIMARY KEY(workspace_id,owner_id,contact_id),
  FOREIGN KEY(workspace_id,owner_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,contact_id) REFERENCES memberships
);
ALTER TABLE chat_contact_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_contact_blocks FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_contact_blocks ON chat_contact_blocks TO CURRENT_USER USING (true);

CREATE FUNCTION chat_contact_is_blocked(w uuid,actor uuid,contact uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.chat_contact_blocks b WHERE b.workspace_id=w AND b.blocked AND
    ((b.owner_id,b.contact_id)=(actor,contact) OR (b.owner_id,b.contact_id)=(contact,actor)));
$$;

CREATE FUNCTION chat_direct_contact(w uuid,thread uuid,actor uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT p.user_id FROM public.chat_threads t JOIN public.chat_participants p
    ON (p.workspace_id,p.thread_id)=(t.workspace_id,t.id)
  WHERE (t.workspace_id,t.id)=(w,thread) AND t.direct_key IS NOT NULL AND p.user_id<>actor;
$$;

CREATE FUNCTION chat_direct_contact_state(w uuid,actor uuid,contact uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('blocked',coalesce(preference.blocked,false),'revision',coalesce(preference.revision,0),
    'can_exchange',NOT public.chat_contact_is_blocked(w,actor,contact))
  FROM (VALUES (1)) seed
  LEFT JOIN public.chat_contact_blocks preference
    ON (preference.workspace_id,preference.owner_id,preference.contact_id)=(w,actor,contact);
$$;

CREATE FUNCTION change_chat_contact_block(w uuid,token_digest text,thread uuid,enabled boolean,expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,true);
        contact uuid;
        current_state public.chat_contact_blocks%ROWTYPE;
        version integer;
BEGIN
  IF enabled IS NULL OR expected IS NULL OR expected<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid contact setting';
  END IF;
  PERFORM public.require_chat_participant(w,thread,actor);
  contact := public.chat_direct_contact(w,thread,actor);
  IF contact IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Direct conversation unavailable'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(w::text,24516));
  SELECT * INTO current_state FROM public.chat_contact_blocks b
    WHERE (b.workspace_id,b.owner_id,b.contact_id)=(w,actor,contact);
  version := coalesce(current_state.revision,0);
  IF enabled=coalesce(current_state.blocked,false) AND (expected=version OR expected=version-1) THEN
    RETURN public.chat_direct_contact_state(w,actor,contact);
  END IF;
  IF expected<>version OR version=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Contact setting changed';
  END IF;
  INSERT INTO public.chat_contact_blocks VALUES (w,actor,contact,version+1,enabled)
    ON CONFLICT (workspace_id,owner_id,contact_id) DO UPDATE
    SET revision=excluded.revision,blocked=excluded.blocked;
  RETURN public.chat_direct_contact_state(w,actor,contact);
END $$;

CREATE FUNCTION read_chat_with_contact(w uuid,token_digest text,thread uuid,before_seq integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb := public.read_chat_with_files(w,token_digest,thread,before_seq);
        actor uuid := public.app_user_id();
        contact uuid := public.chat_direct_contact(w,thread,actor);
BEGIN
  IF contact IS NOT NULL THEN
    page := jsonb_set(page,'{thread,contact}',public.chat_direct_contact_state(w,actor,contact));
  END IF;
  RETURN page;
END $$;

CREATE OR REPLACE FUNCTION chat_event_revision(w uuid, token_digest text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  PERFORM public.provision_project_chat(w,actor);
  RETURN (
    SELECT encode(sha256(convert_to(coalesce(string_agg(to_jsonb(state)::text,E'\n' ORDER BY state.id),''),'UTF8')),'hex')
    FROM (
      SELECT c.*, (SELECT max(e.revision) FROM public.project_team_events e
        WHERE e.workspace_id=w AND e.project_id=c.project_id) AS team_revision,
        CASE WHEN NOT c.is_group AND c.project_id IS NULL THEN
          public.chat_direct_contact_state(w,actor,public.chat_direct_contact(w,c.id,actor))
        END AS contact_state
      FROM public.chat_visible_threads(w,actor) c
    ) state
  );
END $$;

-- A block change takes the exclusive side of this lock without locking a thread.
-- Interaction writes take the shared side and evaluate the current preference.
CREATE FUNCTION enforce_direct_chat_contact() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        contact uuid;
BEGIN
  IF actor IS NULL THEN RETURN NEW; END IF;
  contact := public.chat_direct_contact(NEW.workspace_id,NEW.thread_id,actor);
  IF contact IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW.workspace_id::text,24516));
    IF public.chat_contact_is_blocked(NEW.workspace_id,actor,contact) THEN
      RAISE EXCEPTION USING ERRCODE='PT423',MESSAGE='Direct contact unavailable';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER chat_direct_message_contact BEFORE INSERT ON chat_messages
FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_contact();
CREATE TRIGGER chat_direct_reaction_contact BEFORE INSERT ON chat_reactions
FOR EACH ROW EXECUTE FUNCTION enforce_direct_chat_contact();

CREATE FUNCTION enforce_chat_invitation_contact() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF actor IS NOT NULL AND actor<>NEW.user_id THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW.workspace_id::text,24516));
    IF public.chat_contact_is_blocked(NEW.workspace_id,actor,NEW.user_id) THEN
      RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Participant unavailable';
    END IF;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER chat_invitation_contact BEFORE INSERT ON chat_participants
FOR EACH ROW EXECUTE FUNCTION enforce_chat_invitation_contact();

CREATE OR REPLACE FUNCTION chat_mention_audience(w uuid, thread uuid, actor uuid, recipients uuid[], search text)
RETURNS TABLE(id uuid,name text)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT i.id,i.name
  FROM public.chat_threads t
  JOIN public.memberships m ON m.workspace_id=t.workspace_id AND m.active
  JOIN public.identities i ON i.id=m.user_id AND i.enabled AND i.id<>actor
  WHERE t.workspace_id=w AND t.id=thread
    AND (recipients IS NULL OR i.id=ANY(recipients))
    AND (search IS NULL OR strpos(lower(i.name),lower(search))>0)
    AND NOT public.chat_contact_is_blocked(w,actor,i.id)
    AND (
      (t.project_id IS NULL AND EXISTS (SELECT FROM public.chat_participants p
        WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,i.id) AND p.left_at IS NULL))
      OR (t.project_id IS NOT NULL AND EXISTS (SELECT FROM public.chat_projects(w,i.id) p WHERE p.id=t.project_id))
    )
  ORDER BY lower(i.name),i.id LIMIT 15;
$$;

CREATE FUNCTION enforce_chat_mention_contact() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF actor IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(NEW.workspace_id::text,24516));
  IF public.chat_contact_is_blocked(NEW.workspace_id,actor,NEW.recipient_id) AND NOT EXISTS (
    SELECT FROM public.chat_message_mentions m
    WHERE (m.workspace_id,m.thread_id,m.message_seq,m.recipient_id)=
      (NEW.workspace_id,NEW.thread_id,NEW.message_seq,NEW.recipient_id)
  ) THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Mention recipient unavailable'; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER chat_mention_contact BEFORE INSERT ON chat_message_mentions
FOR EACH ROW EXECUTE FUNCTION enforce_chat_mention_contact();

REVOKE ALL ON FUNCTION chat_contact_is_blocked(uuid,uuid,uuid),chat_direct_contact(uuid,uuid,uuid),
  chat_direct_contact_state(uuid,uuid,uuid),change_chat_contact_block(uuid,text,uuid,boolean,integer),
  read_chat_with_contact(uuid,text,uuid,integer),enforce_direct_chat_contact(),enforce_chat_invitation_contact(),
  enforce_chat_mention_contact() FROM PUBLIC;
