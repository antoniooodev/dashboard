CREATE TABLE workspace_offboarding_delegation_events (
  workspace_id uuid NOT NULL,
  operator_id uuid NOT NULL,
  member_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  request_id uuid NOT NULL,
  previous_expires_at timestamptz CHECK (isfinite(previous_expires_at)),
  expires_at timestamptz CHECK (isfinite(expires_at)),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,operator_id,member_id,revision),
  UNIQUE (actor_id,request_id),
  FOREIGN KEY (workspace_id,operator_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships,
  CHECK (operator_id<>member_id AND previous_expires_at IS DISTINCT FROM expires_at)
);

ALTER TABLE workspace_offboarding_delegation_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_offboarding_delegation_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_offboarding_delegation_events ON workspace_offboarding_delegation_events
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_offboarding_delegation_events ON workspace_offboarding_delegation_events
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION workspace_offboarding_delegation_state(target uuid, operator uuid, member uuid)
RETURNS TABLE(expires_at timestamptz,revision integer)
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF operator=member THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Offboarding operator and member must differ';
  END IF;
  PERFORM 1 FROM public.memberships o JOIN public.memberships m USING (workspace_id)
    WHERE o.workspace_id=target AND o.user_id=operator AND m.user_id=member;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Workspace memberships unavailable';
  END IF;
  RETURN QUERY SELECT
    (SELECT d.expires_at FROM public.workspace_offboarding_delegations d
      WHERE d.workspace_id=target AND d.operator_id=operator AND d.member_id=member),
    (SELECT coalesce(max(e.revision),0) FROM public.workspace_offboarding_delegation_events e
      WHERE e.workspace_id=target AND e.operator_id=operator AND e.member_id=member);
END $$;

CREATE FUNCTION read_workspace_offboarding_delegation(session_digest text,target uuid,operator uuid,member uuid)
RETURNS TABLE(expires_at text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Offboarding delegation access denied';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN QUERY SELECT to_char(s.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),s.revision
    FROM public.workspace_offboarding_delegation_state(target,operator,member) s;
END $$;

CREATE FUNCTION change_workspace_offboarding_delegation(session_digest text,target uuid,operator uuid,member uuid,
    expected_revision integer,expected_expiry timestamptz,next_expiry timestamptz,request_key uuid)
RETURNS TABLE(expires_at text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); current_state record;
        receipt public.workspace_offboarding_delegation_events%ROWTYPE;
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Offboarding delegation change denied';
  END IF;
  IF request_key IS NULL OR expected_revision IS NULL OR expected_revision<0
    OR NOT coalesce(isfinite(expected_expiry),true) OR NOT coalesce(isfinite(next_expiry),true) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid offboarding delegation';
  END IF;
  IF next_expiry IS NOT NULL AND operator=actor THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Self-delegation is unavailable';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text||request_key::text,8273));
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_module_mfa(session_digest);
  SELECT * INTO receipt FROM public.workspace_offboarding_delegation_events e
    WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF ROW(receipt.workspace_id,receipt.operator_id,receipt.member_id,receipt.revision-1,
        receipt.previous_expires_at,receipt.expires_at)
      IS DISTINCT FROM ROW(target,operator,member,expected_revision,expected_expiry,next_expiry) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Offboarding delegation key is already in use';
    END IF;
    RETURN QUERY SELECT to_char(receipt.expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),receipt.revision;
    RETURN;
  END IF;

  SELECT * INTO current_state FROM public.workspace_offboarding_delegation_state(target,operator,member);
  IF expected_revision<>current_state.revision OR current_state.revision=2147483647
    OR expected_expiry IS DISTINCT FROM current_state.expires_at
    OR next_expiry IS NOT DISTINCT FROM current_state.expires_at THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Offboarding delegation changed';
  END IF;
  IF next_expiry IS NULL THEN
    DELETE FROM public.workspace_offboarding_delegations d
      WHERE d.workspace_id=target AND d.operator_id=operator AND d.member_id=member;
  ELSE
    PERFORM 1 FROM public.workspaces w
      JOIN public.memberships o ON o.workspace_id=w.id AND o.user_id=operator
      JOIN public.identities oi ON oi.id=o.user_id
      JOIN public.memberships m ON m.workspace_id=w.id AND m.user_id=member
      JOIN public.workspace_membership_lifecycle_grants g ON g.workspace_id=w.id AND g.operator_id=operator AND g.member_id=member
      JOIN public.workspace_member_directory_readers r ON r.workspace_id=w.id AND r.user_id=operator
      WHERE w.id=target AND w.active AND o.active AND oi.enabled AND m.revoked_at IS NULL
        AND (g.expires_at IS NULL OR g.expires_at>=next_expiry)
        AND (r.expires_at IS NULL OR r.expires_at>=next_expiry)
      FOR SHARE OF w,o,oi,m,g,r;
    IF NOT FOUND OR next_expiry<=clock_timestamp() OR next_expiry>clock_timestamp()+interval '90 days' THEN
      RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Active operator, target lifecycle authority and valid expiry required';
    END IF;
    PERFORM public.require_workspace_module_mfa(session_digest);
    INSERT INTO public.workspace_offboarding_delegations(workspace_id,operator_id,member_id,expires_at)
      VALUES(target,operator,member,next_expiry) ON CONFLICT ON CONSTRAINT workspace_offboarding_delegations_pkey
      DO UPDATE SET expires_at=EXCLUDED.expires_at;
  END IF;
  INSERT INTO public.workspace_offboarding_delegation_events(workspace_id,operator_id,member_id,
      revision,actor_id,request_id,previous_expires_at,expires_at)
    VALUES(target,operator,member,current_state.revision+1,actor,request_key,current_state.expires_at,next_expiry);
  RETURN QUERY SELECT to_char(next_expiry AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),current_state.revision+1;
END $$;

REVOKE ALL ON FUNCTION workspace_offboarding_delegation_state(uuid,uuid,uuid),
  read_workspace_offboarding_delegation(text,uuid,uuid,uuid),
  change_workspace_offboarding_delegation(text,uuid,uuid,uuid,integer,timestamptz,timestamptz,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_offboarding_delegation(text,uuid,uuid,uuid),
  change_workspace_offboarding_delegation(text,uuid,uuid,uuid,integer,timestamptz,timestamptz,uuid) TO dashboard_runtime;

CREATE INDEX offboarding_delegation_audit_recent ON workspace_offboarding_delegation_events(occurred_at DESC);
CREATE UNIQUE INDEX offboarding_delegation_audit_cursor ON workspace_offboarding_delegation_events
  (encode(sha256(uuid_send(actor_id)||uuid_send(request_id)),'hex'));

CREATE OR REPLACE VIEW platform_governance_audit_entries AS
  SELECT 'owner:'||lpad(e.revision::text,10,'0') AS event_key,e.occurred_at,e.kind,e.actor_id,
    e.nominee_id AS account_id,NULL::uuid AS scope_id,NULL::text AS delegation_kind,
    NULL::text AS previous_role,NULL::text AS next_role,NULL::text AS previous_state,NULL::text AS next_state, NULL::uuid AS offboarding_member_id
  FROM platform_owner_events e
  UNION ALL
  SELECT 'delegation:'||encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex'),e.occurred_at,
    CASE WHEN e.expires_at IS NULL THEN 'delegation_revoked' ELSE 'delegation_granted' END,
    e.actor_id,e.account_id,e.scope_id,e.kind,NULL,NULL,NULL,NULL,NULL
  FROM platform_delegation_events e
  UNION ALL
  SELECT 'workspace-role:'||encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex'),e.occurred_at,
    'workspace_role_changed',e.actor_id,e.account_id,e.workspace_id,NULL,e.previous_role,e.role,NULL,NULL,NULL
  FROM workspace_admin_role_events e
  UNION ALL
  SELECT 'defaults:'||lpad(e.revision::text,10,'0'),e.occurred_at,
    'workspace_defaults_changed',e.actor_id,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL
  FROM platform_workspace_default_events e
  UNION ALL
  SELECT 'workspace:'||e.workspace_id::text||':'||lpad(e.revision::text,10,'0'),e.occurred_at,
    'workspace_lifecycle',e.actor_id,NULL,e.workspace_id,NULL,NULL,NULL,e.previous_state,e.state,NULL
  FROM workspace_lifecycle_events e
  UNION ALL
  SELECT 'holding:'||e.holding_id::text||':'||lpad(e.revision::text,10,'0'),e.occurred_at,
    'holding_lifecycle',e.actor_id,NULL,e.holding_id,NULL,NULL,NULL,e.previous_state,e.state,NULL
  FROM holding_lifecycle_events e
  UNION ALL
  SELECT 'association:'||e.workspace_id::text||':'||lpad(e.revision::text,10,'0'),e.occurred_at,
    CASE WHEN e.holding_id IS NULL THEN 'holding_detached'
      WHEN e.previous_holding_id IS NULL THEN 'holding_attached' ELSE 'holding_changed' END,
    e.actor_id,NULL,e.workspace_id,NULL,NULL,NULL,NULL,NULL,NULL
  FROM workspace_holding_events e
  UNION ALL
  SELECT 'offboarding-delegation:'||encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex'),
    e.occurred_at,CASE WHEN e.expires_at IS NULL THEN 'offboarding_delegation_revoked'
      ELSE 'offboarding_delegation_granted' END,
    e.actor_id,e.operator_id,e.workspace_id,NULL,NULL,NULL,NULL,NULL,e.member_id
  FROM workspace_offboarding_delegation_events e;

DROP FUNCTION read_platform_governance_audit(text,text);
CREATE FUNCTION read_platform_governance_audit(session_digest text,after_event text)
RETURNS TABLE(event_key text,occurred_at timestamptz,kind text,actor_id uuid,account_id uuid,
  scope_id uuid,delegation_kind text,previous_role text,next_role text,previous_state text,next_state text,offboarding_member_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE cursor_time timestamptz;
BEGIN
  IF NOT public.platform_owner_can_manage(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform governance access denied';
  END IF;
  IF after_event LIKE 'owner:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.platform_owner_events e
      WHERE e.revision=substring(after_event FROM 7)::bigint;
  ELSIF after_event LIKE 'defaults:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.platform_workspace_default_events e
      WHERE e.revision=substring(after_event FROM 10)::bigint;
  ELSIF after_event LIKE 'delegation:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.platform_delegation_events e
      WHERE encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex')=substring(after_event FROM 12);
  ELSIF after_event LIKE 'offboarding-delegation:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_offboarding_delegation_events e
      WHERE encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex')=substring(after_event FROM 24);
  ELSIF after_event LIKE 'workspace-role:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_admin_role_events e
      WHERE encode(sha256(uuid_send(e.actor_id)||uuid_send(e.request_id)),'hex')=substring(after_event FROM 16);
  ELSIF after_event LIKE 'workspace:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_lifecycle_events e
      WHERE e.workspace_id=split_part(after_event,':',2)::uuid AND e.revision=split_part(after_event,':',3)::bigint;
  ELSIF after_event LIKE 'holding:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.holding_lifecycle_events e
      WHERE e.holding_id=split_part(after_event,':',2)::uuid AND e.revision=split_part(after_event,':',3)::bigint;
  ELSIF after_event LIKE 'association:%' THEN
    SELECT e.occurred_at INTO cursor_time FROM public.workspace_holding_events e
      WHERE e.workspace_id=split_part(after_event,':',2)::uuid AND e.revision=split_part(after_event,':',3)::bigint;
  END IF;
  IF after_event IS NOT NULL AND cursor_time IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid platform governance audit cursor';
  END IF;
  RETURN QUERY
    SELECT e.* FROM public.platform_governance_audit_entries e
    WHERE cursor_time IS NULL OR (e.occurred_at,e.event_key)<(cursor_time,after_event)
    ORDER BY e.occurred_at DESC,e.event_key DESC LIMIT 51;
END $$;

REVOKE ALL ON FUNCTION read_platform_governance_audit(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_platform_governance_audit(text,text) TO dashboard_runtime;
