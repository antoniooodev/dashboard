CREATE TABLE platform_delegation_events (
  actor_id uuid NOT NULL REFERENCES identities,
  request_id uuid NOT NULL,
  kind text NOT NULL,
  workspace_id uuid REFERENCES workspaces,
  holding_id uuid REFERENCES holdings,
  scope_id uuid GENERATED ALWAYS AS (coalesce(workspace_id,holding_id)) STORED,
  account_id uuid NOT NULL REFERENCES identities,
  revision integer NOT NULL CHECK (revision>0),
  previous_expires_at timestamptz CHECK (isfinite(previous_expires_at)),
  expires_at timestamptz CHECK (isfinite(expires_at)),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (actor_id,request_id),
  UNIQUE NULLS NOT DISTINCT (kind,scope_id,account_id,revision),
  CHECK (previous_expires_at IS DISTINCT FROM expires_at),
  CHECK (
    (kind IN ('workspace_operator','workspace_audit_reader','workspace_recovery_reader')
      AND workspace_id IS NOT NULL AND holding_id IS NULL)
    OR (kind IN ('holding_operator','holding_audit_reader')
      AND holding_id IS NOT NULL AND workspace_id IS NULL)
    OR (kind IN ('workspace_provisioner','holding_provisioner')
      AND workspace_id IS NULL AND holding_id IS NULL)
  )
);

ALTER TABLE platform_delegation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_delegation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_platform_delegation_events ON platform_delegation_events
  FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_platform_delegation_events ON platform_delegation_events
  FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION platform_delegation_location(grant_kind text,target_scope uuid)
RETURNS TABLE(relation_name text,scope_column text,account_column text)
LANGUAGE plpgsql IMMUTABLE SET search_path=pg_catalog,public AS $$
BEGIN
  RETURN QUERY
    SELECT location.relation_name,location.scope_column,location.account_column
    FROM (VALUES
      ('workspace_provisioner','platform_workspace_provisioners',NULL,'operator_id'),
      ('holding_provisioner','platform_holding_provisioners',NULL,'operator_id'),
      ('workspace_operator','platform_workspace_operators','workspace_id','operator_id'),
      ('holding_operator','platform_holding_operators','holding_id','operator_id'),
      ('workspace_audit_reader','platform_workspace_audit_readers','workspace_id','reader_id'),
      ('holding_audit_reader','platform_holding_audit_readers','holding_id','reader_id'),
      ('workspace_recovery_reader','platform_recovery_readers','workspace_id','reader_id')
    ) AS location(kind,relation_name,scope_column,account_column)
    WHERE location.kind=grant_kind AND (location.scope_column IS NULL)=(target_scope IS NULL);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid platform delegation scope or kind';
  END IF;
END $$;

CREATE FUNCTION list_platform_delegations(session_digest text,grant_kind text,target_scope uuid,after_account uuid)
RETURNS TABLE(account_id uuid,expires_at text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE location record;
        scope_filter text;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform delegation access denied';
  END IF;
  SELECT * INTO location FROM public.platform_delegation_location(grant_kind,target_scope);
  IF (location.scope_column='workspace_id' AND NOT EXISTS (
        SELECT FROM public.workspaces w WHERE w.id=target_scope))
    OR (location.scope_column='holding_id' AND NOT EXISTS (
        SELECT FROM public.holdings h WHERE h.id=target_scope)) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Platform delegation scope unavailable';
  END IF;
  scope_filter := CASE WHEN location.scope_column IS NULL THEN '$2::uuid IS NULL'
    ELSE format('g.%I=$2',location.scope_column) END;

  RETURN QUERY EXECUTE format(
    'WITH changes AS (
       SELECT DISTINCT ON (e.account_id) e.account_id,e.revision
       FROM public.platform_delegation_events e
       WHERE e.kind=$1 AND e.scope_id IS NOT DISTINCT FROM $2
         AND ($3::uuid IS NULL OR e.account_id>$3)
       ORDER BY e.account_id,e.revision DESC
     ), grants AS (
       SELECT g.%1$I AS account_id,g.expires_at FROM public.%2$I g
       WHERE %3$s AND ($3::uuid IS NULL OR g.%1$I>$3)
     )
     SELECT coalesce(g.account_id,c.account_id),
       to_char(g.expires_at AT TIME ZONE ''UTC'',''YYYY-MM-DD"T"HH24:MI:SS.US"Z"''),
       coalesce(c.revision,0)
     FROM grants g FULL JOIN changes c USING (account_id)
     ORDER BY 1 LIMIT 51',
    location.account_column,location.relation_name,scope_filter
  ) USING grant_kind,target_scope,after_account;
END $$;

CREATE FUNCTION change_platform_delegation(
  session_digest text,grant_kind text,target_scope uuid,target_account uuid,
  expected_revision integer,expected_expiry timestamptz,next_expiry timestamptz,request_key uuid
) RETURNS TABLE(account_id uuid,expires_at text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        location record;
        row_filter text;
        current_expiry timestamptz;
        current_revision integer;
        receipt public.platform_delegation_events%ROWTYPE;
        affected integer;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform delegation change denied';
  END IF;
  IF target_account IS NULL OR request_key IS NULL OR expected_revision IS NULL
    OR expected_revision<0 OR NOT coalesce(isfinite(expected_expiry),true)
    OR NOT coalesce(isfinite(next_expiry),true) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid platform delegation change';
  END IF;
  SELECT * INTO location FROM public.platform_delegation_location(grant_kind,target_scope);
  IF target_account=actor AND next_expiry IS NOT NULL THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Self-delegation is unavailable';
  END IF;

  -- Serialize platform delegation writes, including first grants and reused request keys.
  PERFORM pg_advisory_xact_lock(hashtextextended('platform_delegation_changes',4421));
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform delegation change denied';
  END IF;
  SELECT e.* INTO receipt FROM public.platform_delegation_events e
  WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF ROW(receipt.kind,receipt.scope_id,receipt.account_id,receipt.revision-1,
      receipt.previous_expires_at,receipt.expires_at) IS DISTINCT FROM
      ROW(grant_kind,target_scope,target_account,expected_revision,expected_expiry,next_expiry) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Platform delegation key is already in use';
    END IF;
    RETURN QUERY SELECT receipt.account_id,
      to_char(receipt.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      receipt.revision;
    RETURN;
  END IF;

  row_filter := format('g.%I=$1 AND %s',location.account_column,
    CASE WHEN location.scope_column IS NULL THEN '$2::uuid IS NULL'
      ELSE format('g.%I=$2',location.scope_column) END);
  -- Existing lifecycle commands lock an operator grant before its scope.
  EXECUTE format('SELECT g.expires_at FROM public.%I g WHERE %s FOR UPDATE',location.relation_name,row_filter)
    INTO current_expiry USING target_account,target_scope;
  IF location.scope_column='workspace_id' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(target_scope::text,5321));
    PERFORM FROM public.workspaces w WHERE w.id=target_scope FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Workspace unavailable';
    END IF;
  ELSIF location.scope_column='holding_id' THEN
    PERFORM FROM public.holdings h WHERE h.id=target_scope FOR KEY SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Holding unavailable';
    END IF;
  END IF;
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform delegation change denied';
  END IF;

  SELECT coalesce(max(e.revision),0) INTO current_revision FROM public.platform_delegation_events e
  WHERE e.kind=grant_kind AND e.scope_id IS NOT DISTINCT FROM target_scope AND e.account_id=target_account;
  IF expected_revision<>current_revision OR current_revision=2147483647
    OR expected_expiry IS DISTINCT FROM current_expiry THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Platform delegation changed';
  END IF;
  IF next_expiry IS NOT DISTINCT FROM current_expiry THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Platform delegation already has that state';
  END IF;
  IF next_expiry IS NOT NULL THEN
    PERFORM FROM public.identities i WHERE i.id=target_account AND i.enabled FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Platform delegation account unavailable';
    END IF;
    -- A concurrent account update can hold this row past either authority deadline.
    IF NOT public.platform_owner_can_manage(session_digest) THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform delegation change denied';
    END IF;
    IF next_expiry<=clock_timestamp() OR next_expiry>clock_timestamp()+interval '90 days' THEN
      RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Platform delegation expiry unavailable';
    END IF;
  END IF;

  IF next_expiry IS NULL THEN
    EXECUTE format('DELETE FROM public.%I g WHERE %s',location.relation_name,row_filter)
      USING target_account,target_scope;
  ELSIF current_expiry IS NOT NULL THEN
    EXECUTE format('UPDATE public.%I g SET expires_at=$3,issued_by=session_user WHERE %s',
      location.relation_name,row_filter) USING target_account,target_scope,next_expiry;
  ELSIF location.scope_column IS NULL THEN
    EXECUTE format('INSERT INTO public.%I(%I,expires_at) VALUES($1,$2) ON CONFLICT DO NOTHING',
      location.relation_name,location.account_column) USING target_account,next_expiry;
  ELSE
    EXECUTE format('INSERT INTO public.%I(%I,%I,expires_at) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      location.relation_name,location.account_column,location.scope_column)
      USING target_account,target_scope,next_expiry;
  END IF;
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Platform delegation changed';
  END IF;

  INSERT INTO public.platform_delegation_events(
    actor_id,request_id,kind,workspace_id,holding_id,account_id,revision,previous_expires_at,expires_at
  ) VALUES(actor,request_key,grant_kind,
    CASE WHEN location.scope_column='workspace_id' THEN target_scope END,
    CASE WHEN location.scope_column='holding_id' THEN target_scope END,
    target_account,current_revision+1,current_expiry,next_expiry);
  RETURN QUERY SELECT target_account,
    to_char(next_expiry AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    current_revision+1;
END $$;

REVOKE ALL ON FUNCTION platform_delegation_location(text,uuid),
  list_platform_delegations(text,text,uuid,uuid),
  change_platform_delegation(text,text,uuid,uuid,integer,timestamptz,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_platform_delegations(text,text,uuid,uuid),
  change_platform_delegation(text,text,uuid,uuid,integer,timestamptz,timestamptz,uuid) TO dashboard_runtime;
