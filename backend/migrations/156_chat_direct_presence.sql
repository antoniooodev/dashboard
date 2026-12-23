CREATE UNLOGGED TABLE chat_direct_presence (
  workspace_id uuid NOT NULL,
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  thread_id uuid NOT NULL,
  user_id uuid NOT NULL,
  membership_revision integer NOT NULL,
  module_revision integer NOT NULL,
  lease_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY(workspace_id,session_id),
  FOREIGN KEY(workspace_id,thread_id,user_id) REFERENCES chat_participants ON DELETE CASCADE
);
CREATE INDEX chat_direct_presence_peer ON chat_direct_presence(workspace_id,thread_id,user_id,expires_at);
CREATE INDEX chat_direct_presence_expiry ON chat_direct_presence(expires_at);
ALTER TABLE chat_direct_presence ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_direct_presence FORCE ROW LEVEL SECURITY;
CREATE POLICY control_chat_direct_presence ON chat_direct_presence TO CURRENT_USER USING (true);

CREATE FUNCTION chat_presence_contact(w uuid,thread uuid,actor uuid) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE contact uuid;
BEGIN
  PERFORM public.require_chat_participant(w,thread,actor);
  SELECT public.chat_direct_contact(w,thread,actor) INTO contact;
  IF contact IS NULL THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Direct conversation unavailable'; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(w::text,24516));
  IF public.chat_contact_is_blocked(w,actor,contact) OR public.active_workspace_member(contact,w) IS NOT TRUE
    OR NOT EXISTS (SELECT FROM public.chat_participants p
      WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,contact) AND p.left_at IS NULL)
  THEN RETURN NULL; END IF;
  RETURN contact;
END $$;

CREATE FUNCTION read_chat_direct_presence(w uuid,token_digest text,thread uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        contact uuid := public.chat_presence_contact(w,thread,actor);
BEGIN
  RETURN jsonb_build_object('peer_visible',EXISTS (
    SELECT FROM public.chat_direct_presence p JOIN public.sessions s ON s.id=p.session_id AND s.user_id=p.user_id
    JOIN public.memberships m ON (m.workspace_id,m.user_id,m.status_revision)=(p.workspace_id,p.user_id,p.membership_revision)
    WHERE (p.workspace_id,p.thread_id,p.user_id)=(w,thread,contact) AND p.expires_at>clock_timestamp()
      AND p.module_revision=coalesce((SELECT max(c.revision) FROM public.workspace_module_changes c
        WHERE c.workspace_id=w AND c.module='chat'),0)
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes'
  ));
END $$;

CREATE FUNCTION change_chat_direct_presence(w uuid,token_digest text,thread uuid,lease uuid,action text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.chat_actor(w,token_digest,false);
        current_session uuid;
        version integer;
        module_version integer;
        expiry timestamptz;
BEGIN
  IF lease IS NULL OR action IS NULL OR action NOT IN ('start','refresh','stop') THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid presence command';
  END IF;
  SELECT s.id INTO STRICT current_session FROM public.sessions s WHERE s.digest=token_digest AND s.user_id=actor;
  IF action='stop' THEN
    DELETE FROM public.chat_direct_presence p WHERE (p.workspace_id,p.session_id,p.thread_id,p.lease_id)=(w,current_session,thread,lease);
    RETURN true;
  END IF;
  IF public.chat_presence_contact(w,thread,actor) IS NULL THEN RETURN false; END IF;
  SELECT m.status_revision INTO STRICT version FROM public.memberships m WHERE (m.workspace_id,m.user_id)=(w,actor);
  SELECT coalesce(max(c.revision),0) INTO module_version FROM public.workspace_module_changes c
    WHERE c.workspace_id=w AND c.module='chat';
  expiry := clock_timestamp()+interval '45 seconds';
  IF action='start' THEN
    INSERT INTO public.chat_direct_presence VALUES(w,current_session,thread,actor,version,module_version,lease,expiry)
      ON CONFLICT(workspace_id,session_id) DO UPDATE
      SET thread_id=excluded.thread_id,lease_id=excluded.lease_id,expires_at=excluded.expires_at,
        membership_revision=excluded.membership_revision,module_revision=excluded.module_revision;
    RETURN true;
  END IF;
  UPDATE public.chat_direct_presence p SET expires_at=expiry
    WHERE (p.workspace_id,p.session_id,p.thread_id,p.lease_id)=(w,current_session,thread,lease)
      AND p.membership_revision=version AND p.module_revision=module_version AND p.expires_at>clock_timestamp();
  RETURN FOUND;
END $$;

CREATE FUNCTION clear_blocked_chat_direct_presence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.chat_direct_presence p USING public.chat_threads t
    WHERE (t.workspace_id,t.id)=(p.workspace_id,p.thread_id) AND t.workspace_id=NEW.workspace_id
      AND t.direct_key=least(NEW.owner_id,NEW.contact_id)::text||','||greatest(NEW.owner_id,NEW.contact_id)::text;
  RETURN NEW;
END $$;

CREATE TRIGGER clear_blocked_chat_direct_presence AFTER INSERT OR UPDATE OF blocked ON chat_contact_blocks
FOR EACH ROW WHEN (NEW.blocked) EXECUTE FUNCTION clear_blocked_chat_direct_presence();

CREATE FUNCTION prune_chat_direct_presence() RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  DELETE FROM public.chat_direct_presence p USING (
    SELECT c.workspace_id,c.session_id FROM public.chat_direct_presence c
    WHERE c.expires_at<=clock_timestamp() ORDER BY c.expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
  ) expired WHERE (p.workspace_id,p.session_id)=(expired.workspace_id,expired.session_id);
$$;

REVOKE ALL ON FUNCTION chat_presence_contact(uuid,uuid,uuid),read_chat_direct_presence(uuid,text,uuid),
  change_chat_direct_presence(uuid,text,uuid,uuid,text),clear_blocked_chat_direct_presence(),
  prune_chat_direct_presence() FROM PUBLIC;
