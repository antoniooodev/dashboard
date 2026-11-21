ALTER TABLE workspace_storage_policies
  ADD COLUMN quota_revision integer NOT NULL DEFAULT 0 CHECK (quota_revision>=0);

CREATE TABLE workspace_storage_quota_delegations (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  max_quota_bytes bigint NOT NULL CHECK (max_quota_bytes>0),
  expires_at timestamptz,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_storage_quota_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_storage_quota_delegations FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_storage_quota_delegations ON workspace_storage_quota_delegations
  TO CURRENT_USER USING (true);

CREATE TABLE workspace_storage_quota_events (
  workspace_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  previous_quota_bytes bigint NOT NULL CHECK (previous_quota_bytes>0),
  quota_bytes bigint NOT NULL CHECK (quota_bytes>0 AND quota_bytes<>previous_quota_bytes),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,revision),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE workspace_storage_quota_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_storage_quota_events FORCE ROW LEVEL SECURITY;
CREATE POLICY owner_reads_storage_quota_events ON workspace_storage_quota_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_storage_quota_events ON workspace_storage_quota_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION can_manage_storage_quota(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.storage_enabled(target) AND EXISTS (
    SELECT FROM public.workspace_storage_quota_delegations d
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND (d.expires_at IS NULL OR d.expires_at>now())
  )
$$;

CREATE FUNCTION require_storage_quota_manager(target uuid, session_digest text) RETURNS bigint
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE ceiling bigint;
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Storage quota administration denied';
  END IF;
  SELECT d.max_quota_bytes INTO ceiling
  FROM public.workspace_storage_quota_delegations d
  JOIN public.workspace_modules m ON m.workspace_id=d.workspace_id AND m.module='storage'
  WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
    AND (d.expires_at IS NULL OR d.expires_at>clock_timestamp())
  FOR SHARE OF d,m;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Storage quota administration denied';
  END IF;
  IF NOT EXISTS (SELECT FROM public.sessions s
    WHERE s.digest=session_digest AND s.user_id=public.app_user_id() AND s.membership_mfa
      AND s.authenticated_at BETWEEN clock_timestamp()-interval '10 minutes' AND clock_timestamp()
      AND s.expires_at>clock_timestamp() AND s.last_active_at>clock_timestamp()-interval '30 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT428', MESSAGE='Recent multifactor authentication required';
  END IF;
  RETURN ceiling;
END $$;

CREATE FUNCTION read_storage_quota(target uuid, session_digest text)
RETURNS TABLE(quota_bytes bigint, used_bytes bigint, max_quota_bytes bigint, revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE ceiling bigint;
BEGIN
  ceiling := public.require_storage_quota_manager(target,session_digest);
  RETURN QUERY SELECT p.quota_bytes,public.attachment_bytes_used(target),ceiling,p.quota_revision
    FROM public.workspace_storage_policies p WHERE p.workspace_id=target;
END $$;

CREATE FUNCTION change_storage_quota(target uuid, session_digest text, next_quota bigint, expected_revision integer)
RETURNS TABLE(quota_bytes bigint, used_bytes bigint, max_quota_bytes bigint, revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        policy public.workspace_storage_policies%ROWTYPE;
        charged bigint;
        ceiling bigint;
BEGIN
  IF next_quota IS NULL OR next_quota<=0 OR expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid storage quota change';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Storage quota administration denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  -- File uploads and replacements use this same lock before reserving additional bytes.
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,6842));
  SELECT p.* INTO policy FROM public.workspace_storage_policies p WHERE p.workspace_id=target FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Storage quota administration denied';
  END IF;
  ceiling := public.require_storage_quota_manager(target,session_digest);
  charged := public.attachment_bytes_used(target);

  IF next_quota=policy.quota_bytes AND (expected_revision=policy.quota_revision OR (
    policy.quota_revision-expected_revision=1 AND EXISTS (
      SELECT FROM public.workspace_storage_quota_events e
      WHERE e.workspace_id=target AND e.revision=policy.quota_revision
        AND e.actor_id=actor AND e.quota_bytes=next_quota
    )
  )) THEN
    RETURN QUERY SELECT policy.quota_bytes,charged,ceiling,policy.quota_revision;
    RETURN;
  END IF;
  IF expected_revision<>policy.quota_revision OR policy.quota_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Storage quota revision changed';
  END IF;
  IF next_quota<charged OR next_quota>ceiling THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Storage quota outside authorized or charged byte limits';
  END IF;

  UPDATE public.workspace_storage_policies p
    SET quota_bytes=next_quota,quota_revision=policy.quota_revision+1 WHERE p.workspace_id=target;
  INSERT INTO public.workspace_storage_quota_events(workspace_id,revision,actor_id,previous_quota_bytes,quota_bytes)
    VALUES(target,policy.quota_revision+1,actor,policy.quota_bytes,next_quota);
  RETURN QUERY SELECT next_quota,charged,ceiling,policy.quota_revision+1;
END $$;

REVOKE ALL ON FUNCTION can_manage_storage_quota(uuid),require_storage_quota_manager(uuid,text),
  read_storage_quota(uuid,text),change_storage_quota(uuid,text,bigint,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_manage_storage_quota(uuid),read_storage_quota(uuid,text),
  change_storage_quota(uuid,text,bigint,integer) TO dashboard_runtime;
