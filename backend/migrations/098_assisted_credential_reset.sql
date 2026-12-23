CREATE TABLE platform_credential_reset_delegations (
  operator_id uuid NOT NULL REFERENCES identities,
  account_id uuid NOT NULL REFERENCES identities,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (operator_id,account_id),
  CHECK (operator_id<>account_id)
);

CREATE TABLE workspace_credential_reset_delegations (
  workspace_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  account_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,operator_id,account_id),
  FOREIGN KEY (workspace_id,operator_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships,
  CHECK (operator_id<>account_id)
);

CREATE TABLE platform_credential_reset_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid REFERENCES workspaces,
  actor_id uuid NOT NULL REFERENCES identities,
  account_id uuid NOT NULL REFERENCES identities,
  request_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor_id,request_id),
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,account_id) REFERENCES memberships,
  CHECK (actor_id<>account_id)
);
CREATE INDEX platform_credential_resets_by_account
  ON platform_credential_reset_attempts(account_id,occurred_at DESC);

CREATE TABLE platform_credential_reset_results (
  attempt_id uuid PRIMARY KEY REFERENCES platform_credential_reset_attempts,
  workspace_id uuid REFERENCES workspaces,
  status text NOT NULL CHECK (status IN ('accepted','rejected','delivery_unknown')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

ALTER TABLE platform_credential_reset_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_credential_reset_delegations FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_credential_reset_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_credential_reset_delegations FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_credential_reset_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_credential_reset_attempts FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_credential_reset_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_credential_reset_results FORCE ROW LEVEL SECURITY;

CREATE POLICY provision_platform_credential_reset_delegations ON platform_credential_reset_delegations
  TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY provision_workspace_credential_reset_delegations ON workspace_credential_reset_delegations
  TO CURRENT_USER USING (true) WITH CHECK (true);
CREATE POLICY read_credential_reset_attempts ON platform_credential_reset_attempts
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_credential_reset_attempts ON platform_credential_reset_attempts
  FOR INSERT TO CURRENT_USER WITH CHECK (true);
CREATE POLICY read_credential_reset_results ON platform_credential_reset_results
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_credential_reset_results ON platform_credential_reset_results
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION require_platform_credential_reset_access(session_digest text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
  END IF;
END $$;

CREATE FUNCTION can_initiate_workspace_credential_reset(target_workspace uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.active_workspace_member(public.app_user_id(),target_workspace)
    AND public.can_read_workspace_members(target_workspace)
    AND EXISTS (SELECT FROM public.workspace_admin_roles r
      WHERE r.workspace_id=target_workspace AND r.user_id=public.app_user_id())
    AND EXISTS (SELECT FROM public.workspace_credential_reset_delegations d
      WHERE d.workspace_id=target_workspace AND d.operator_id=public.app_user_id()
        AND d.expires_at>clock_timestamp())
$$;

CREATE FUNCTION can_request_workspace_credential_reset(target_workspace uuid,target_account uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT target_account<>public.app_user_id()
    AND public.can_initiate_workspace_credential_reset(target_workspace)
    AND EXISTS (SELECT FROM public.workspace_credential_reset_delegations d
      WHERE d.workspace_id=target_workspace AND d.operator_id=public.app_user_id()
        AND d.account_id=target_account AND d.expires_at>clock_timestamp())
    AND EXISTS (SELECT FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
      WHERE m.workspace_id=target_workspace AND m.user_id=target_account
        AND m.active AND m.revoked_at IS NULL AND i.enabled)
    AND NOT EXISTS (SELECT FROM public.workspace_admin_roles r
      WHERE r.workspace_id=target_workspace AND r.user_id=target_account)
    AND NOT EXISTS (SELECT FROM public.memberships m WHERE m.user_id=target_account
      AND m.workspace_id<>target_workspace AND m.revoked_at IS NULL)
    AND NOT EXISTS (SELECT FROM public.platform_owner_seat s WHERE s.owner_id=target_account OR
      (s.nominee_id=target_account AND s.offer_expires_at>clock_timestamp()))
$$;

CREATE FUNCTION require_credential_reset_target(
  session_digest text,target_workspace uuid,target_account uuid,provider_issuer text
) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        target_subject text;
        scope_expiry timestamptz;
BEGIN
  IF actor IS NULL OR target_account IS NULL OR actor=target_account THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
  END IF;
  IF target_workspace IS NULL THEN
    PERFORM public.require_platform_credential_reset_access(session_digest);
    SELECT d.expires_at INTO scope_expiry FROM public.platform_credential_reset_delegations d
      WHERE d.operator_id=actor AND d.account_id=target_account AND d.expires_at>clock_timestamp() FOR SHARE;
  ELSE
    PERFORM 1 FROM public.platform_owner_seat FOR SHARE;
    PERFORM pg_advisory_xact_lock_shared(hashtextextended(target_workspace::text,5321));
    IF public.can_initiate_workspace_credential_reset(target_workspace) IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
    END IF;
    IF public.can_request_workspace_credential_reset(target_workspace,target_account) IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
    END IF;
    PERFORM public.require_workspace_module_mfa(session_digest);
    SELECT d.expires_at INTO scope_expiry FROM public.workspace_credential_reset_delegations d
      WHERE d.workspace_id=target_workspace AND d.operator_id=actor AND d.account_id=target_account
        AND d.expires_at>clock_timestamp() FOR SHARE;
  END IF;
  IF scope_expiry IS NULL OR scope_expiry<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
  END IF;

  -- The identity lock also serializes foreign-key checks for new memberships in other workspaces.
  SELECT i.subject INTO target_subject FROM public.identities i
    WHERE i.id=target_account AND i.enabled AND i.issuer=provider_issuer
      AND i.subject ~ '^[A-Za-z0-9_:@.~+-]{1,250}$' AND i.subject NOT IN ('.','..') FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Credential reset account unavailable';
  END IF;
  IF target_workspace IS NOT NULL AND
    public.can_request_workspace_credential_reset(target_workspace,target_account) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
  END IF;
  IF scope_expiry<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN target_subject;
END $$;

CREATE FUNCTION reserve_credential_reset(
  session_digest text,target_workspace uuid,target_account uuid,provider_issuer text,request_key uuid
) RETURNS TABLE(attempt_id uuid,initiating_actor uuid,subject text,status text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        target_subject text;
        receipt public.platform_credential_reset_attempts%ROWTYPE;
        receipt_status text;
BEGIN
  IF request_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid credential reset key';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||request_key::text,6539));
  target_subject := public.require_credential_reset_target(session_digest,target_workspace,target_account,provider_issuer);

  SELECT * INTO receipt FROM public.platform_credential_reset_attempts a
    WHERE a.actor_id=actor AND a.request_id=request_key;
  IF FOUND THEN
    IF ROW(receipt.workspace_id,receipt.account_id) IS DISTINCT FROM ROW(target_workspace,target_account) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Credential reset key is already in use';
    END IF;
    SELECT r.status INTO receipt_status FROM public.platform_credential_reset_results r WHERE r.attempt_id=receipt.id;
    RETURN QUERY SELECT NULL::uuid,NULL::uuid,NULL::text,coalesce(receipt_status,
      CASE WHEN receipt.occurred_at>clock_timestamp()-interval '1 minute' THEN 'sending' ELSE 'delivery_unknown' END);
    RETURN;
  END IF;
  IF EXISTS (SELECT FROM public.platform_credential_reset_attempts a
    WHERE a.account_id=target_account AND a.occurred_at>clock_timestamp()-interval '16 minutes') THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='A credential reset was recently requested';
  END IF;
  INSERT INTO public.platform_credential_reset_attempts(workspace_id,actor_id,account_id,request_id)
    VALUES(target_workspace,actor,target_account,request_key) RETURNING id INTO attempt_id;
  RETURN QUERY SELECT attempt_id,actor,target_subject,'sending'::text;
END $$;

CREATE FUNCTION authorize_credential_reset_dispatch(
  session_digest text,target_attempt uuid,provider_issuer text,provider_subject text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE receipt public.platform_credential_reset_attempts%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target_attempt::text,6541));
  SELECT * INTO receipt FROM public.platform_credential_reset_attempts a
    WHERE a.id=target_attempt AND a.actor_id=public.app_user_id();
  IF NOT FOUND OR receipt.occurred_at<=clock_timestamp()-interval '1 minute'
    OR EXISTS (SELECT FROM public.platform_credential_reset_results r WHERE r.attempt_id=target_attempt) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Credential reset dispatch unavailable';
  END IF;
  IF public.require_credential_reset_target(session_digest,receipt.workspace_id,receipt.account_id,provider_issuer)
    IS DISTINCT FROM provider_subject OR receipt.occurred_at<=clock_timestamp()-interval '1 minute' THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Credential reset dispatch denied';
  END IF;
END $$;

CREATE FUNCTION complete_credential_reset(target_attempt uuid,initiating_actor uuid,result_status text) RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  INSERT INTO public.platform_credential_reset_results(attempt_id,workspace_id,status)
    SELECT a.id,a.workspace_id,result_status FROM public.platform_credential_reset_attempts a
      WHERE a.id=target_attempt AND a.actor_id=initiating_actor AND result_status IN ('accepted','rejected','delivery_unknown')
    ON CONFLICT (attempt_id) DO NOTHING
$$;

REVOKE ALL ON FUNCTION require_platform_credential_reset_access(text),can_initiate_workspace_credential_reset(uuid),
  can_request_workspace_credential_reset(uuid,uuid),
  require_credential_reset_target(text,uuid,uuid,text),reserve_credential_reset(text,uuid,uuid,text,uuid),
  authorize_credential_reset_dispatch(text,uuid,text,text),complete_credential_reset(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION require_platform_credential_reset_access(text),can_request_workspace_credential_reset(uuid,uuid),
  reserve_credential_reset(text,uuid,uuid,text,uuid),authorize_credential_reset_dispatch(text,uuid,text,text),
  complete_credential_reset(uuid,uuid,text) TO dashboard_runtime;
