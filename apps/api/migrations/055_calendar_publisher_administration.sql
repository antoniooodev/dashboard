CREATE TABLE workspace_calendar_publisher_delegations (
  workspace_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  member_id uuid NOT NULL,
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,operator_id,member_id),
  FOREIGN KEY (workspace_id,operator_id) REFERENCES memberships ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships ON DELETE CASCADE,
  CHECK (operator_id<>member_id)
);
ALTER TABLE workspace_calendar_publisher_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_calendar_publisher_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_calendar_publisher_delegations ON workspace_calendar_publisher_delegations
  TO CURRENT_USER USING (true);

CREATE TABLE workspace_calendar_publisher_events (
  workspace_id uuid NOT NULL,
  member_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  enabled boolean NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,member_id,revision),
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE workspace_calendar_publisher_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_calendar_publisher_events FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_reads_calendar_publisher_events ON workspace_calendar_publisher_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_calendar_publisher_events ON workspace_calendar_publisher_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION can_manage_calendar_publishers(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.workspace_module_enabled(target,'calendar') AND EXISTS (
    SELECT FROM public.workspace_calendar_publisher_delegations d
    WHERE d.workspace_id=target AND d.operator_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>now())
      AND NOT EXISTS (SELECT FROM public.workspace_admin_roles a
        WHERE a.workspace_id=target AND a.user_id=d.member_id)
  )
$$;

CREATE FUNCTION require_calendar_publisher_manager(target uuid, session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_manage_calendar_publishers(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar publisher administration denied';
  END IF;
  IF NOT EXISTS (SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND s.membership_mfa
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
END $$;

CREATE FUNCTION list_calendar_publishers(target uuid, session_digest text, after_member uuid)
RETURNS TABLE(id uuid,name text,eligible boolean,enabled boolean,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_calendar_publisher_manager(target,session_digest);
  RETURN QUERY
    SELECT m.user_id,i.name,m.active AND i.enabled,p.user_id IS NOT NULL,coalesce(e.revision,0)
    FROM public.workspace_calendar_publisher_delegations d
    JOIN public.memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.member_id
    JOIN public.identities i ON i.id=m.user_id
    LEFT JOIN public.workspace_calendar_publishers p ON p.workspace_id=m.workspace_id AND p.user_id=m.user_id
    LEFT JOIN LATERAL (SELECT h.revision FROM public.workspace_calendar_publisher_events h
      WHERE h.workspace_id=m.workspace_id AND h.member_id=m.user_id ORDER BY h.revision DESC LIMIT 1) e ON true
    WHERE d.workspace_id=target AND d.operator_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp())
      AND (after_member IS NULL OR m.user_id>after_member)
      AND NOT EXISTS (SELECT FROM public.workspace_admin_roles a
        WHERE a.workspace_id=target AND a.user_id=m.user_id)
    ORDER BY m.user_id LIMIT 51;
END $$;

CREATE FUNCTION change_calendar_publisher(
  target uuid, session_digest text, member uuid, next_enabled boolean, expected_revision integer
) RETURNS TABLE(enabled boolean,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        eligible boolean;
        current_enabled boolean;
        current_revision integer;
        previous public.workspace_calendar_publisher_events%ROWTYPE;
BEGIN
  IF next_enabled IS NULL OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid calendar publisher change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar publisher administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_calendar_publisher_manager(target,session_digest);

  SELECT m.active AND i.enabled INTO eligible
  FROM public.workspace_calendar_publisher_delegations d
  JOIN public.memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.member_id
  JOIN public.identities i ON i.id=m.user_id
  WHERE d.workspace_id=target AND d.operator_id=actor AND d.member_id=member
    AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp())
    AND NOT EXISTS (SELECT FROM public.workspace_admin_roles a
      WHERE a.workspace_id=target AND a.user_id=member)
  FOR SHARE OF d,m,i;
  IF NOT FOUND OR (next_enabled AND NOT eligible) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar publisher target unavailable';
  END IF;

  SELECT EXISTS (SELECT FROM public.workspace_calendar_publishers p
    WHERE p.workspace_id=target AND p.user_id=member) INTO current_enabled;
  SELECT * INTO previous FROM public.workspace_calendar_publisher_events h
    WHERE h.workspace_id=target AND h.member_id=member ORDER BY h.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  IF current_enabled=next_enabled AND (expected_revision=current_revision OR (
    current_revision-expected_revision=1 AND previous.actor_id=actor AND previous.enabled=next_enabled
  )) THEN
    RETURN QUERY SELECT current_enabled,current_revision;
    RETURN;
  END IF;
  IF expected_revision<>current_revision THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Calendar publisher revision changed';
  END IF;

  IF next_enabled THEN
    INSERT INTO public.workspace_calendar_publishers(workspace_id,user_id) VALUES(target,member);
  ELSE
    DELETE FROM public.workspace_calendar_publishers p WHERE p.workspace_id=target AND p.user_id=member;
  END IF;
  INSERT INTO public.workspace_calendar_publisher_events(workspace_id,member_id,revision,actor_id,enabled)
    VALUES(target,member,current_revision+1,actor,next_enabled);
  RETURN QUERY SELECT next_enabled,current_revision+1;
END $$;

REVOKE ALL ON FUNCTION can_manage_calendar_publishers(uuid),require_calendar_publisher_manager(uuid,text),
  list_calendar_publishers(uuid,text,uuid),change_calendar_publisher(uuid,text,uuid,boolean,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_manage_calendar_publishers(uuid),list_calendar_publishers(uuid,text,uuid),
  change_calendar_publisher(uuid,text,uuid,boolean,integer) TO dashboard_runtime;
