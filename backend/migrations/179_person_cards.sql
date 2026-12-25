-- What people tell their colleagues about themselves. The account owns the card;
-- active members of a shared workspace can read it.
CREATE TABLE person_cards (
  user_id uuid PRIMARY KEY REFERENCES identities,
  title text NOT NULL DEFAULT '' CHECK (length(title)<=80),
  about text NOT NULL DEFAULT '' CHECK (length(about)<=280),
  photo bytea CHECK (octet_length(photo) BETWEEN 1 AND 65536),
  photo_revision integer NOT NULL DEFAULT 0 CHECK (photo_revision>=0),
  version integer NOT NULL DEFAULT 1 CHECK (version>0)
);
ALTER TABLE person_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE person_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY own_person_card ON person_cards USING (user_id=app_user_id()) WITH CHECK (user_id=app_user_id());
CREATE POLICY read_person_cards ON person_cards FOR SELECT TO CURRENT_USER USING (true);
GRANT SELECT,INSERT ON person_cards TO dashboard_runtime;
GRANT UPDATE(title,about,photo,photo_revision,version) ON person_cards TO dashboard_runtime;

-- Internal: callers check that the reader can see this person.
CREATE FUNCTION person_summary(person uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('id',i.id,'name',i.name)
    || CASE WHEN c.title<>'' THEN jsonb_build_object('title',c.title) ELSE '{}'::jsonb END
    || CASE WHEN c.photo IS NOT NULL THEN jsonb_build_object('photo',c.photo_revision) ELSE '{}'::jsonb END
  FROM public.identities i LEFT JOIN public.person_cards c ON c.user_id=i.id WHERE i.id=person
$$;

CREATE FUNCTION person_readable(w uuid,person uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(w) AND EXISTS (
    SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id AND i.enabled
    WHERE m.workspace_id=w AND m.user_id=person AND m.active)
$$;

-- Lists only the projects and teams that the reader and the person have in common.
CREATE FUNCTION read_person_card(w uuid,person uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.person_summary(person)||jsonb_build_object(
    'about',coalesce((SELECT c.about FROM public.person_cards c WHERE c.user_id=person),''),
    'own',person=public.app_user_id(),
    'projects',CASE WHEN public.workspace_module_enabled(w,'projects') THEN coalesce((
      SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,'color',p.color) ORDER BY p.name,p.id)
      FROM public.projects p WHERE p.workspace_id=w AND NOT EXISTS (
        SELECT FROM unnest(ARRAY[person,public.app_user_id()]) wanted
        WHERE p.lead_id IS DISTINCT FROM wanted AND NOT EXISTS (
          SELECT FROM public.project_members r WHERE (r.workspace_id,r.project_id,r.user_id)=(w,p.id,wanted)))
    ),'[]'::jsonb) ELSE '[]'::jsonb END,
    'teams',coalesce((
      SELECT jsonb_agg(t.name ORDER BY t.name) FROM public.workspace_teams t
      WHERE t.workspace_id=w AND NOT EXISTS (
        SELECT FROM unnest(ARRAY[person,public.app_user_id()]) wanted
        WHERE NOT EXISTS (
          SELECT FROM public.workspace_team_members r WHERE (r.workspace_id,r.team_id,r.user_id)=(w,t.id,wanted)))
    ),'[]'::jsonb))
  WHERE public.person_readable(w,person)
$$;
-- Membership of a colleague is visible to the functions above, not to the runtime role.
CREATE POLICY person_card_teams ON workspace_teams FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id));
CREATE POLICY person_card_team_members ON workspace_team_members FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id));

CREATE FUNCTION read_person_photo(w uuid,person uuid) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT c.photo FROM public.person_cards c WHERE c.user_id=person AND public.person_readable(w,person)
$$;

-- The host, the people connected to the room and, for the host, everyone invited.
-- `media` matches the participant identity of the media service.
CREATE FUNCTION read_meeting_people(w uuid,meeting uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(public.person_summary(p.user_id)
      ||jsonb_build_object('host',p.user_id=e.organizer_id)
      ||CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('media',s.id) ELSE '{}'::jsonb END
    ORDER BY p.user_id=e.organizer_id DESC,i.name,i.id),'[]'::jsonb)
  FROM public.calendar_events e
  JOIN public.meeting_participants p ON (p.workspace_id,p.meeting_id)=(e.workspace_id,e.id)
  JOIN public.identities i ON i.id=p.user_id AND i.enabled
  LEFT JOIN public.meeting_room_sessions s
    ON (s.workspace_id,s.meeting_id,s.user_id)=(p.workspace_id,p.meeting_id,p.user_id) AND s.left_at IS NULL
  WHERE (e.workspace_id,e.id)=(w,meeting)
    AND public.meeting_payload(w,meeting)->>'access'='admitted'
    AND public.active_workspace_member(p.user_id,w)
    AND (p.user_id=e.organizer_id OR s.id IS NOT NULL OR e.organizer_id=public.app_user_id())
$$;

CREATE OR REPLACE FUNCTION read_meeting_messages(target uuid,room uuid,token_digest text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE host boolean; result jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text || room::text,7342));
  host := public.meeting_collaboration_host(target,room,true,token_digest);
  SELECT coalesce(jsonb_agg(to_jsonb(messages) ORDER BY messages.position),'[]') INTO result
  FROM (
    SELECT m.id,m.position,m.body,m.sent_at,i.name AS author,m.author_id,coalesce((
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

-- Adds the people of the conversation, and the author of each message by reference.
CREATE FUNCTION read_chat_with_people(w uuid,token_digest text,thread uuid,before_seq integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE page jsonb := public.read_chat_with_links(w,token_digest,thread,before_seq);
        project uuid := (page->'thread'->>'project_id')::uuid;
        present uuid[]; authors jsonb;
BEGIN
  IF project IS NULL THEN
    present := ARRAY(SELECT p.user_id FROM public.chat_participants p
      WHERE (p.workspace_id,p.thread_id)=(w,thread) AND p.left_at IS NULL);
  ELSE
    present := ARRAY(SELECT p.lead_id FROM public.projects p WHERE (p.workspace_id,p.id)=(w,project)
      UNION SELECT r.user_id FROM public.project_members r WHERE (r.workspace_id,r.project_id)=(w,project));
  END IF;
  SELECT coalesce(jsonb_object_agg(m.seq,m.author_id),'{}'::jsonb) INTO authors
  FROM public.chat_messages m WHERE (m.workspace_id,m.thread_id)=(w,thread)
    AND m.seq IN (SELECT (item->>'seq')::integer FROM jsonb_array_elements(page->'messages') item);
  RETURN jsonb_build_object(
    'thread',(page->'thread')||jsonb_build_object('people',coalesce((
      SELECT jsonb_agg(public.person_summary(i.id) ORDER BY i.name,i.id)
      FROM public.identities i JOIN public.memberships m ON (m.workspace_id,m.user_id)=(w,i.id) AND m.active
      WHERE i.id=ANY(present) AND i.enabled),'[]'::jsonb)),
    'messages',coalesce((
      SELECT jsonb_agg(item||jsonb_build_object('author_id',authors->(item->>'seq')) ORDER BY position)
      FROM jsonb_array_elements(page->'messages') WITH ORDINALITY AS entries(item,position)),'[]'::jsonb));
END $$;

-- Direct conversations also name the contact, so that the list can show who it is.
CREATE OR REPLACE FUNCTION list_chat_with_previews(w uuid,token_digest text,before_thread uuid) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(item||CASE WHEN m.seq IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('last',
    CASE WHEN m.moderated_at IS NOT NULL THEN '{"removed":true}'::jsonb
    ELSE jsonb_build_object('author',i.name,'own',m.author_id=public.app_user_id(),'body',left(m.body,160)) END) END
    ||CASE WHEN contact.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('person',public.person_summary(contact.id)) END
    ORDER BY position),'[]'::jsonb)
  FROM jsonb_array_elements(public.list_chat_with_channels(w,token_digest,before_thread)) WITH ORDINALITY AS summaries(item,position)
  LEFT JOIN public.chat_messages m
    ON (m.workspace_id,m.thread_id,m.seq)=(w,(item->>'id')::uuid,(item->>'last_seq')::integer)
  LEFT JOIN public.identities i ON i.id=m.author_id
  LEFT JOIN LATERAL (
    SELECT peer.id FROM public.identities peer
    JOIN public.memberships active ON (active.workspace_id,active.user_id)=(w,peer.id) AND active.active
    WHERE peer.id=public.chat_direct_contact(w,(item->>'id')::uuid,public.app_user_id()) AND peer.enabled
  ) contact ON true
$$;

CREATE OR REPLACE FUNCTION list_chat_members(w uuid, token_digest text, search text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
BEGIN
  RETURN coalesce((
    SELECT jsonb_agg(public.person_summary(person.id) ORDER BY person.name,person.id) FROM (
      SELECT i.id,i.name FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE m.workspace_id=w AND m.active AND i.enabled AND i.id<>actor
        AND position(lower(coalesce(search,'')) IN lower(i.name))>0
      ORDER BY i.name,i.id LIMIT 40
    ) person
  ),'[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION person_summary(uuid),person_readable(uuid,uuid),read_person_card(uuid,uuid),
  read_person_photo(uuid,uuid),read_meeting_people(uuid,uuid),read_chat_with_people(uuid,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_person_card(uuid,uuid),read_person_photo(uuid,uuid),read_meeting_people(uuid,uuid)
  TO dashboard_runtime;
