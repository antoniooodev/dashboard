CREATE TABLE workspace_member_limit_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  member_limit integer CHECK (member_limit>0),
  actor_id uuid NOT NULL REFERENCES identities,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,revision)
);
ALTER TABLE workspace_member_limit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_member_limit_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_workspace_member_limits ON workspace_member_limit_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_workspace_member_limits ON workspace_member_limit_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION count_workspace_seats(target uuid) RETURNS integer
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT count(*)::integer FROM public.memberships
  WHERE workspace_id=target AND revoked_at IS NULL
$$;

CREATE FUNCTION manage_workspace_member_limit(target uuid, session_digest text, expected integer, next_limit integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); used integer; current_revision integer;
        latest public.workspace_member_limit_events%ROWTYPE;
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace member limit access denied';
  END IF;
  PERFORM 1 FROM public.platform_workspace_operators
    WHERE workspace_id=target AND operator_id=actor AND expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace member limit access denied';
  END IF;
  IF (expected IS NULL AND next_limit IS NOT NULL) OR expected<0 OR next_limit<1 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid workspace member limit';
  END IF;
  IF expected IS NULL THEN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,8041));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtextextended(target::text,8041));
  END IF;
  SELECT * INTO latest FROM public.workspace_member_limit_events
    WHERE workspace_id=target ORDER BY revision DESC LIMIT 1;
  current_revision := coalesce(latest.revision,0);
  used := public.count_workspace_seats(target);
  IF expected IS NOT NULL THEN
    IF expected<>current_revision AND NOT (
      latest.actor_id IS NOT DISTINCT FROM actor AND expected=current_revision-1
      AND latest.member_limit IS NOT DISTINCT FROM next_limit
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace member limit changed';
    END IF;
    IF latest.member_limit IS DISTINCT FROM next_limit THEN
      IF next_limit<used THEN
        RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Workspace member limit below occupied seats';
      END IF;
      IF current_revision=2147483647 THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace member limit revision exhausted';
      END IF;
      current_revision := current_revision+1;
      INSERT INTO public.workspace_member_limit_events(workspace_id,revision,member_limit,actor_id)
        VALUES(target,current_revision,next_limit,actor);
      latest.member_limit := next_limit;
    END IF;
  END IF;
  RETURN jsonb_build_object('member_limit',latest.member_limit,'used',used,'revision',current_revision);
END $$;

CREATE FUNCTION enforce_workspace_member_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE seat_limit integer;
BEGIN
  IF NEW.revoked_at IS NOT NULL OR (TG_OP='UPDATE' AND OLD.workspace_id=NEW.workspace_id AND OLD.revoked_at IS NULL) THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.workspace_id::text,8041));
  SELECT e.member_limit INTO seat_limit FROM public.workspace_member_limit_events e
    WHERE e.workspace_id=NEW.workspace_id ORDER BY e.revision DESC LIMIT 1;
  IF seat_limit IS NOT NULL AND public.count_workspace_seats(NEW.workspace_id)>seat_limit THEN
    RAISE EXCEPTION USING ERRCODE='PT429', MESSAGE='Workspace member limit reached';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER enforce_workspace_member_limit
  AFTER INSERT OR UPDATE OF revoked_at,workspace_id ON memberships
  FOR EACH ROW EXECUTE FUNCTION enforce_workspace_member_limit();

REVOKE ALL ON FUNCTION count_workspace_seats(uuid),manage_workspace_member_limit(uuid,text,integer,integer),
  enforce_workspace_member_limit() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION manage_workspace_member_limit(uuid,text,integer,integer) TO dashboard_runtime;
