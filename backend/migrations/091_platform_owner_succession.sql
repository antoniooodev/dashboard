DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='dashboard_platform_owner_recovery') THEN
    CREATE ROLE dashboard_platform_owner_recovery NOLOGIN;
  END IF;
END $$;

CREATE TABLE platform_owner_seat (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  owner_id uuid REFERENCES identities,
  revision integer NOT NULL DEFAULT 0 CHECK (revision>=0),
  nominee_id uuid REFERENCES identities,
  offer_expires_at timestamptz CHECK (isfinite(offer_expires_at)),
  CHECK ((owner_id IS NULL)=(revision=0)),
  CHECK ((nominee_id IS NULL)=(offer_expires_at IS NULL)),
  CHECK (nominee_id IS NULL OR (owner_id IS NOT NULL AND nominee_id<>owner_id))
);
INSERT INTO platform_owner_seat DEFAULT VALUES;

CREATE TABLE platform_owner_events (
  revision integer PRIMARY KEY CHECK (revision>0),
  kind text NOT NULL CHECK (kind IN ('bootstrap','offer','accept','cancel','recovery_requested','recovered')),
  actor_id uuid REFERENCES identities,
  previous_owner_id uuid REFERENCES identities,
  nominee_id uuid NOT NULL REFERENCES identities,
  request_id uuid,
  request_revision integer,
  operator_role name,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (request_revision IS NULL OR revision=request_revision+1),
  CHECK ((kind='bootstrap')=(actor_id IS NULL)),
  CHECK ((kind='bootstrap')=(previous_owner_id IS NULL)),
  CHECK ((kind='bootstrap')=(request_id IS NULL)),
  CHECK ((request_id IS NULL)=(request_revision IS NULL)),
  CHECK ((kind IN ('bootstrap','recovery_requested','recovered'))=(operator_role IS NOT NULL))
);
CREATE UNIQUE INDEX platform_owner_mutation_receipt ON platform_owner_events(actor_id,request_id)
  WHERE kind IN ('offer','accept','cancel');

CREATE TABLE platform_owner_recovery_officers (
  database_role name PRIMARY KEY,
  identity_id uuid NOT NULL UNIQUE REFERENCES identities,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at))
);

CREATE TABLE platform_owner_recovery_requests (
  id uuid PRIMARY KEY,
  opened_revision integer NOT NULL UNIQUE REFERENCES platform_owner_events,
  proposed_by uuid NOT NULL REFERENCES identities,
  proposer_role name NOT NULL,
  nominee_id uuid NOT NULL REFERENCES identities,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  completed_revision integer UNIQUE REFERENCES platform_owner_events,
  CHECK (proposed_by<>nominee_id),
  CHECK (completed_revision IS NULL OR completed_revision=opened_revision+1)
);

ALTER TABLE platform_owner_seat ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_seat FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_events FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_recovery_officers ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_recovery_officers FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_owner_recovery_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY read_owner_seat ON platform_owner_seat FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY write_owner_seat ON platform_owner_seat FOR UPDATE TO CURRENT_USER USING(true) WITH CHECK(true);
CREATE POLICY read_owner_events ON platform_owner_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_owner_events ON platform_owner_events FOR INSERT TO CURRENT_USER WITH CHECK(true);
CREATE POLICY provision_owner_recovery_officers ON platform_owner_recovery_officers TO CURRENT_USER USING(true) WITH CHECK(true);
CREATE POLICY read_owner_recovery_requests ON platform_owner_recovery_requests FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY start_owner_recovery_requests ON platform_owner_recovery_requests FOR INSERT TO CURRENT_USER WITH CHECK(true);
CREATE POLICY finish_owner_recovery_requests ON platform_owner_recovery_requests FOR UPDATE TO CURRENT_USER USING(true) WITH CHECK(true);

CREATE FUNCTION protect_platform_owner_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS (SELECT FROM public.platform_owner_seat WHERE owner_id=OLD.id FOR SHARE) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Transfer platform ownership before disabling this account';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_platform_owner_account BEFORE UPDATE OF enabled ON identities
FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled) EXECUTE FUNCTION protect_platform_owner_account();

CREATE FUNCTION bootstrap_platform_owner(candidate uuid) RETURNS integer
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE next_revision integer;
BEGIN
  -- Acquire the identity before the seat, matching the account suspension trigger.
  PERFORM 1 FROM public.identities WHERE id=candidate AND enabled FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='An active Owner account is required';
  END IF;
  UPDATE public.platform_owner_seat SET owner_id=candidate,revision=1 WHERE owner_id IS NULL RETURNING revision INTO next_revision;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='The platform Owner has already been provisioned';
  END IF;
  INSERT INTO public.platform_owner_events(revision,kind,nominee_id,operator_role)
    VALUES(next_revision,'bootstrap',candidate,session_user);
  RETURN next_revision;
END $$;

CREATE FUNCTION platform_ownership_access(session_digest text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN u.id=s.owner_id THEN 'owner' ELSE 'nominee' END
  FROM public.active_session_user(session_digest,false) u
  JOIN public.platform_owner_seat s
    ON u.id=s.owner_id OR (u.id=s.nominee_id AND s.offer_expires_at>clock_timestamp())
  WHERE u.id=public.app_user_id()
$$;

CREATE FUNCTION platform_owner_can_manage(session_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.active_session_user(session_digest,false) u WHERE u.id=public.app_user_id();
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM 1 FROM public.platform_owner_seat WHERE owner_id=public.app_user_id() FOR SHARE;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN true;
END $$;

CREATE FUNCTION read_platform_ownership(session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
DECLARE actor uuid := public.app_user_id();
        seat public.platform_owner_seat%ROWTYPE;
        offer_live boolean;
        can_accept boolean;
BEGIN
  PERFORM 1 FROM public.active_session_user(session_digest,false) u WHERE u.id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform ownership access denied'; END IF;
  SELECT * INTO seat FROM public.platform_owner_seat FOR SHARE;
  offer_live := coalesce(seat.offer_expires_at>clock_timestamp(),false);
  can_accept := offer_live AND actor IS NOT DISTINCT FROM seat.nominee_id;
  IF actor IS DISTINCT FROM seat.owner_id AND NOT can_accept THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform ownership access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN jsonb_build_object(
    'revision',seat.revision,
    'owner',(SELECT jsonb_build_object('id',i.id,'name',i.name) FROM public.identities i WHERE i.id=seat.owner_id),
    'offer',CASE WHEN offer_live THEN jsonb_build_object(
      'nominee',(SELECT jsonb_build_object('id',i.id,'name',i.name) FROM public.identities i WHERE i.id=seat.nominee_id),
      'expires_at',seat.offer_expires_at
    ) END,
    'can_offer',actor=seat.owner_id AND NOT offer_live,
    'can_accept',can_accept
  );
END $$;

CREATE FUNCTION change_platform_ownership(
  session_digest text, request_key uuid, expected_revision integer, action text, candidate uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        seat public.platform_owner_seat%ROWTYPE;
        receipt public.platform_owner_events%ROWTYPE;
        nominee_active boolean;
        offer_live boolean;
        next_revision integer;
BEGIN
  IF request_key IS NULL OR expected_revision IS NULL OR expected_revision<1 OR
    action IS NULL OR action NOT IN ('offer','accept','cancel') OR (action='offer')<>(candidate IS NOT NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid ownership command';
  END IF;
  PERFORM 1 FROM public.active_session_user(session_digest,false) u WHERE u.id=actor;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform ownership access denied'; END IF;
  -- Lock any new nominee first so disabling an identity and moving the seat serialize consistently.
  IF action='offer' THEN
    IF NOT EXISTS (SELECT FROM public.platform_owner_seat WHERE owner_id=actor) AND NOT EXISTS (
      SELECT FROM public.platform_owner_events e WHERE e.actor_id=actor AND e.request_id=request_key
        AND e.kind IN ('offer','accept','cancel')
    ) THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform ownership access denied'; END IF;
    PERFORM 1 FROM public.identities WHERE id=candidate AND enabled FOR SHARE;
    nominee_active := FOUND;
  END IF;
  SELECT * INTO seat FROM public.platform_owner_seat FOR UPDATE;
  SELECT * INTO receipt FROM public.platform_owner_events e WHERE e.actor_id=actor
    AND e.request_id=request_key AND e.kind IN ('offer','accept','cancel');
  IF FOUND THEN
    PERFORM public.require_workspace_module_mfa(session_digest);
    IF receipt.kind<>action OR receipt.request_revision<>expected_revision OR
      (action='offer' AND receipt.nominee_id<>candidate) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Ownership request key was already used';
    END IF;
    RETURN jsonb_build_object('revision',receipt.revision,'action',receipt.kind);
  END IF;
  IF (action='accept' AND actor IS DISTINCT FROM seat.nominee_id) OR
    (action<>'accept' AND actor IS DISTINCT FROM seat.owner_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform ownership access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF seat.revision<>expected_revision THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Platform ownership changed';
  END IF;
  offer_live := coalesce(seat.offer_expires_at>clock_timestamp(),false);
  IF (action='offer')=offer_live THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Ownership offer state changed';
  END IF;
  IF action='offer' AND (NOT nominee_active OR candidate=actor) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='An eligible distinct nominee is required';
  END IF;
  next_revision := seat.revision+1;
  UPDATE public.platform_owner_seat SET
    owner_id=CASE WHEN action='accept' THEN actor ELSE seat.owner_id END,
    nominee_id=CASE WHEN action='offer' THEN candidate END,
    offer_expires_at=CASE WHEN action='offer' THEN clock_timestamp()+interval '24 hours' END,
    revision=next_revision;
  INSERT INTO public.platform_owner_events(revision,kind,actor_id,previous_owner_id,nominee_id,request_id,request_revision)
    VALUES(next_revision,action,actor,seat.owner_id,coalesce(candidate,seat.nominee_id),request_key,expected_revision);
  RETURN jsonb_build_object('revision',next_revision,'action',action);
END $$;

CREATE FUNCTION platform_owner_recovery_officer(login_role name) RETURNS uuid
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT o.identity_id FROM public.platform_owner_recovery_officers o JOIN public.identities i ON i.id=o.identity_id
  WHERE o.database_role=login_role AND o.expires_at>clock_timestamp() AND i.enabled FOR SHARE OF o,i
$$;

CREATE FUNCTION request_platform_owner_recovery(request_key uuid, expected_revision integer, candidate uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.platform_owner_recovery_officer(session_user);
        seat public.platform_owner_seat%ROWTYPE;
        prior public.platform_owner_recovery_requests%ROWTYPE;
        next_revision integer;
BEGIN
  IF actor IS NULL OR actor=candidate THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery access denied';
  END IF;
  IF request_key IS NULL OR expected_revision IS NULL OR expected_revision<1 OR candidate IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid Owner recovery request';
  END IF;
  PERFORM 1 FROM public.identities WHERE id=candidate AND enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='An active nominee is required'; END IF;
  SELECT * INTO seat FROM public.platform_owner_seat FOR UPDATE;
  IF public.platform_owner_recovery_officer(session_user) IS DISTINCT FROM actor THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery access denied';
  END IF;
  SELECT * INTO prior FROM public.platform_owner_recovery_requests WHERE id=request_key;
  IF FOUND THEN
    IF prior.proposed_by<>actor OR prior.proposer_role<>session_user OR prior.nominee_id<>candidate OR
      prior.opened_revision-1<>expected_revision THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Owner recovery request key was already used';
    END IF;
    RETURN prior.opened_revision;
  END IF;
  IF seat.owner_id=actor THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery access denied'; END IF;
  IF seat.owner_id IS NULL OR seat.revision<>expected_revision OR seat.owner_id=candidate THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Platform ownership changed';
  END IF;
  next_revision := seat.revision+1;
  UPDATE public.platform_owner_seat SET revision=next_revision;
  INSERT INTO public.platform_owner_events(revision,kind,actor_id,previous_owner_id,nominee_id,request_id,request_revision,operator_role)
    VALUES(next_revision,'recovery_requested',actor,seat.owner_id,candidate,request_key,expected_revision,session_user);
  INSERT INTO public.platform_owner_recovery_requests(id,opened_revision,proposed_by,proposer_role,nominee_id,expires_at)
    VALUES(request_key,next_revision,actor,session_user,candidate,clock_timestamp()+interval '1 hour');
  RETURN next_revision;
END $$;

CREATE FUNCTION approve_platform_owner_recovery(request_key uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.platform_owner_recovery_officer(session_user);
        proposal public.platform_owner_recovery_requests%ROWTYPE;
        receipt public.platform_owner_events%ROWTYPE;
        seat public.platform_owner_seat%ROWTYPE;
        next_revision integer;
BEGIN
  IF actor IS NULL THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery access denied'; END IF;
  SELECT * INTO proposal FROM public.platform_owner_recovery_requests WHERE id=request_key;
  IF NOT FOUND OR actor IN (proposal.proposed_by,proposal.nominee_id) OR session_user=proposal.proposer_role THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery access denied';
  END IF;
  IF public.platform_owner_recovery_officer(proposal.proposer_role) IS DISTINCT FROM proposal.proposed_by THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery proposal no longer authorized';
  END IF;
  PERFORM 1 FROM public.identities WHERE id=proposal.nominee_id AND enabled FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='An active nominee is required'; END IF;
  SELECT * INTO seat FROM public.platform_owner_seat FOR UPDATE;
  IF public.platform_owner_recovery_officer(session_user) IS DISTINCT FROM actor OR
    public.platform_owner_recovery_officer(proposal.proposer_role) IS DISTINCT FROM proposal.proposed_by THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery officers are no longer authorized';
  END IF;
  SELECT * INTO proposal FROM public.platform_owner_recovery_requests WHERE id=request_key;
  IF proposal.completed_revision IS NOT NULL THEN
    SELECT * INTO receipt FROM public.platform_owner_events WHERE revision=proposal.completed_revision;
    IF receipt.actor_id=actor AND receipt.operator_role=session_user THEN RETURN receipt.revision; END IF;
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Owner recovery already approved';
  END IF;
  IF seat.owner_id=actor THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Owner recovery access denied'; END IF;
  IF proposal.opened_revision<>seat.revision OR proposal.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Owner recovery proposal is stale or expired';
  END IF;
  next_revision := seat.revision+1;
  UPDATE public.platform_owner_seat SET owner_id=proposal.nominee_id,revision=next_revision,nominee_id=NULL,offer_expires_at=NULL;
  INSERT INTO public.platform_owner_events(revision,kind,actor_id,previous_owner_id,nominee_id,request_id,request_revision,operator_role)
    VALUES(next_revision,'recovered',actor,seat.owner_id,proposal.nominee_id,request_key,proposal.opened_revision,session_user);
  UPDATE public.platform_owner_recovery_requests SET completed_revision=next_revision WHERE id=request_key;
  RETURN next_revision;
END $$;

REVOKE ALL ON FUNCTION protect_platform_owner_account(), bootstrap_platform_owner(uuid),
  platform_ownership_access(text), platform_owner_can_manage(text), read_platform_ownership(text),
  change_platform_ownership(text,uuid,integer,text,uuid), platform_owner_recovery_officer(name),
  request_platform_owner_recovery(uuid,integer,uuid), approve_platform_owner_recovery(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION platform_ownership_access(text), read_platform_ownership(text),
  change_platform_ownership(text,uuid,integer,text,uuid) TO dashboard_runtime;
GRANT EXECUTE ON FUNCTION request_platform_owner_recovery(uuid,integer,uuid), approve_platform_owner_recovery(uuid)
  TO dashboard_platform_owner_recovery;
