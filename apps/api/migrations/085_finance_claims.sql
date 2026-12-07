CREATE TABLE finance_workflow_policies (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  receipt_policy text NOT NULL CHECK (receipt_policy IN ('none','required')),
  cost_center_required boolean NOT NULL,
  allow_cancel boolean NOT NULL,
  allow_reimbursement boolean NOT NULL
);
CREATE TABLE finance_allowed_currencies (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  max_amount numeric CHECK (max_amount>0 AND max_amount<1000000000000000000 AND scale(max_amount)<=4),
  PRIMARY KEY (workspace_id,currency)
);
CREATE TABLE finance_cost_centers (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  code text NOT NULL CHECK (code ~ '^[A-Z0-9][A-Z0-9_-]{0,31}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  active boolean NOT NULL,
  PRIMARY KEY (workspace_id,code)
);
CREATE TABLE finance_approver_delegations (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  can_reimburse boolean NOT NULL,
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);

ALTER TABLE expense_drafts ADD COLUMN finance_locked boolean NOT NULL DEFAULT false;
CREATE POLICY finance_claim_lock_draft ON expense_drafts TO CURRENT_USER
  USING(owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id))
  WITH CHECK(owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));

CREATE TABLE finance_expense_claims (
  workspace_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  approver_id uuid NOT NULL CHECK (owner_id<>approver_id),
  cost_center_code text,
  draft_revision integer NOT NULL CHECK (draft_revision>0),
  spent_on date NOT NULL,
  amount numeric NOT NULL,
  currency text NOT NULL,
  category text NOT NULL,
  description text NOT NULL,
  project_id uuid,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','approved','rejected','cancelled','reimbursed')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (workspace_id,draft_id),
  FOREIGN KEY (workspace_id,draft_id) REFERENCES expense_drafts,
  FOREIGN KEY (workspace_id,owner_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,approver_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,cost_center_code) REFERENCES finance_cost_centers
);
CREATE INDEX finance_expense_claims_approver_recent ON finance_expense_claims(workspace_id,approver_id,created_at DESC,draft_id DESC);
CREATE TABLE finance_expense_events (
  workspace_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('submitted','approved','rejected','cancelled','reimbursed')),
  reason text CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
  occurred_at timestamptz NOT NULL,
  CHECK (status NOT IN ('approved','rejected','reimbursed') OR reason IS NOT NULL),
  PRIMARY KEY (workspace_id,draft_id,revision),
  UNIQUE (workspace_id,actor_id,request_id),
  FOREIGN KEY (workspace_id,draft_id) REFERENCES finance_expense_claims,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);

ALTER TABLE finance_workflow_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_workflow_policies FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_allowed_currencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_allowed_currencies FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_cost_centers ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_cost_centers FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_approver_delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_approver_delegations FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_expense_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_expense_claims FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_expense_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_expense_events FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_finance_workflow ON finance_workflow_policies TO CURRENT_USER USING(true);
CREATE POLICY provision_finance_currencies ON finance_allowed_currencies TO CURRENT_USER USING(true);
CREATE POLICY provision_finance_cost_centers ON finance_cost_centers TO CURRENT_USER USING(true);
CREATE POLICY provision_finance_approvers ON finance_approver_delegations TO CURRENT_USER USING(true);
CREATE POLICY read_finance_claims ON finance_expense_claims FOR SELECT TO CURRENT_USER
  USING(permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
CREATE POLICY submit_finance_claims ON finance_expense_claims FOR INSERT TO CURRENT_USER
  WITH CHECK(owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
CREATE POLICY change_finance_claims ON finance_expense_claims FOR UPDATE TO CURRENT_USER
  USING(permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
CREATE POLICY read_finance_events ON finance_expense_events FOR SELECT TO CURRENT_USER
  USING(permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
CREATE POLICY append_finance_events ON finance_expense_events FOR INSERT TO CURRENT_USER
  WITH CHECK(actor_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
CREATE POLICY personal_finance_claim_status ON finance_expense_claims FOR SELECT TO dashboard_runtime
  USING(owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
GRANT SELECT (workspace_id,draft_id,status,revision) ON finance_expense_claims TO dashboard_runtime;

CREATE FUNCTION preserve_claimed_expense_draft() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.finance_locked OR EXISTS (
    SELECT FROM public.finance_expense_claims c WHERE c.workspace_id=OLD.workspace_id AND c.draft_id=OLD.id
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Submitted expense drafts are immutable';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER preserve_claimed_expense_draft BEFORE UPDATE OR DELETE ON expense_drafts
  FOR EACH ROW EXECUTE FUNCTION preserve_claimed_expense_draft();

CREATE FUNCTION require_finance_claim_scope(target uuid,session_digest text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF target IS NULL OR actor IS NULL OR nullif(current_setting('app.workspace_id',true),'')::uuid IS DISTINCT FROM target
    OR NOT EXISTS (SELECT FROM public.active_session_user(session_digest,false) u WHERE u.id=actor) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance claim scope denied';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  IF public.permitted_workspace(target) IS NOT TRUE OR public.finance_enabled(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance claim scope denied';
  END IF;
  RETURN actor;
END $$;

CREATE FUNCTION live_finance_approvers(target uuid)
RETURNS TABLE(id uuid,name text,can_reimburse boolean)
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT i.id,i.name,d.can_reimburse
  FROM public.finance_approver_delegations d
  JOIN public.memberships m USING (workspace_id,user_id)
  JOIN public.identities i ON i.id=d.user_id
  WHERE d.workspace_id=target AND d.expires_at>clock_timestamp() AND m.active AND i.enabled
$$;

CREATE FUNCTION lock_finance_approver(target uuid,approver uuid) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE grant_expires timestamptz;
        reimbursement boolean;
BEGIN
  SELECT d.expires_at,d.can_reimburse INTO grant_expires,reimbursement
  FROM public.finance_approver_delegations d
  JOIN public.memberships m USING (workspace_id,user_id)
  JOIN public.identities i ON i.id=d.user_id
  WHERE d.workspace_id=target AND d.user_id=approver AND d.expires_at>clock_timestamp() AND m.active AND i.enabled
  FOR SHARE OF d,m,i;
  IF grant_expires IS NULL OR grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance approval delegation unavailable';
  END IF;
  RETURN reimbursement;
END $$;

CREATE FUNCTION allowed_finance_claim_actions(
  claim_status text,owns_claim boolean,can_review boolean,can_cancel boolean,can_reimburse boolean
) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $$
  SELECT CASE
    WHEN claim_status='submitted' AND owns_claim AND can_cancel THEN ARRAY['cancel']
    WHEN claim_status='submitted' AND can_review THEN ARRAY['approve','reject']
    WHEN claim_status='approved' AND can_review AND can_reimburse THEN ARRAY['reimburse']
    ELSE ARRAY[]::text[]
  END
$$;

CREATE FUNCTION finance_claim_preview(claim public.finance_expense_claims,owner_name text,approver_name text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
  SELECT jsonb_build_object(
    'id',claim.draft_id,'owner_id',claim.owner_id,'approver_id',claim.approver_id,
    'owner_name',owner_name,'approver_name',approver_name,'cost_center_code',claim.cost_center_code,
    'status',claim.status,'revision',claim.revision,'spent_on',claim.spent_on,'amount',trim_scale(claim.amount)::text,
    'currency',claim.currency,'category',claim.category,'description',claim.description,
    'updated_at',claim.updated_at
  )
$$;

CREATE FUNCTION finance_claim_payload(target uuid,draft uuid,actor uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
  SELECT public.finance_claim_preview(c,o.name,a.name) || jsonb_build_object(
    'actions',public.allowed_finance_claim_actions(
      c.status,c.owner_id=actor,approval.id IS NOT NULL AND p.workspace_id IS NOT NULL,p.allow_cancel,
      p.allow_reimbursement AND approval.can_reimburse
    ),
    'history',coalesce((
      SELECT jsonb_agg(jsonb_build_object('revision',e.revision,'status',e.status,
        'actor_id',e.actor_id,'reason',e.reason,'occurred_at',e.occurred_at) ORDER BY e.revision)
      FROM public.finance_expense_events e WHERE e.workspace_id=c.workspace_id AND e.draft_id=c.draft_id
    ),'[]'::jsonb)
  )
  FROM public.finance_expense_claims c
  JOIN public.identities o ON o.id=c.owner_id
  JOIN public.identities a ON a.id=c.approver_id
  LEFT JOIN public.finance_workflow_policies p ON p.workspace_id=c.workspace_id
  LEFT JOIN public.live_finance_approvers(target) approval ON approval.id=actor AND approval.id=c.approver_id
  WHERE c.workspace_id=target AND c.draft_id=draft
    AND (c.owner_id=actor OR (p.workspace_id IS NOT NULL AND approval.id IS NOT NULL))
$$;

CREATE FUNCTION finance_claim_options(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        policy public.finance_workflow_policies%ROWTYPE;
BEGIN
  SELECT p.* INTO policy FROM public.finance_workflow_policies p WHERE p.workspace_id=target;
  IF NOT FOUND THEN
    RETURN '{"enabled":false,"receipt_policy":null,"cost_center_required":false,"allow_cancel":false,"allow_reimbursement":false,"can_review":false,"approvers":[],"cost_centers":[],"limits":[]}'::jsonb;
  END IF;
  RETURN jsonb_build_object(
    'enabled',true,'receipt_policy',policy.receipt_policy,'cost_center_required',policy.cost_center_required,
    'allow_cancel',policy.allow_cancel,'allow_reimbursement',policy.allow_reimbursement,
    'can_review',EXISTS(SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor),
    'approvers',coalesce((SELECT jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) ORDER BY a.name,a.id)
      FROM public.live_finance_approvers(target) a WHERE a.id<>actor),'[]'::jsonb),
    'cost_centers',coalesce((SELECT jsonb_agg(jsonb_build_object('code',c.code,'name',c.name) ORDER BY c.code)
      FROM public.finance_cost_centers c WHERE c.workspace_id=target AND c.active),'[]'::jsonb),
    'limits',coalesce((SELECT jsonb_agg(jsonb_build_object('currency',l.currency,'max_amount',trim_scale(l.max_amount)::text) ORDER BY l.currency)
      FROM public.finance_allowed_currencies l WHERE l.workspace_id=target),'[]'::jsonb)
  );
END $$;

CREATE FUNCTION finance_claim_queue(target uuid,session_digest text,before_id uuid,page_size integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        before_time timestamptz;
BEGIN
  IF NOT EXISTS (SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
    OR NOT EXISTS (SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance approval queue denied';
  END IF;
  IF page_size IS NULL OR page_size<1 OR page_size>50 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid finance queue limit';
  END IF;
  IF before_id IS NOT NULL THEN
    SELECT c.created_at INTO before_time FROM public.finance_expense_claims c
    WHERE c.workspace_id=target AND c.approver_id=actor AND c.draft_id=before_id;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid finance queue cursor'; END IF;
  END IF;
  RETURN (
    WITH candidates AS (
      SELECT c AS claim FROM public.finance_expense_claims c
      WHERE c.workspace_id=target AND c.approver_id=actor
        AND (before_time IS NULL OR (c.created_at,c.draft_id)<(before_time,before_id))
        AND EXISTS(SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor)
        AND EXISTS(SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
      ORDER BY c.created_at DESC,c.draft_id DESC LIMIT page_size+1
    ), page AS (
      SELECT c.claim,o.name AS owner_name,a.name AS approver_name
      FROM candidates c JOIN public.identities o ON o.id=(c.claim).owner_id JOIN public.identities a ON a.id=(c.claim).approver_id
      ORDER BY (c.claim).created_at DESC,(c.claim).draft_id DESC LIMIT page_size
    )
    SELECT jsonb_build_object('items',coalesce((
      SELECT jsonb_agg(public.finance_claim_preview(p.claim,p.owner_name,p.approver_name)
        ORDER BY (p.claim).created_at DESC,(p.claim).draft_id DESC) FROM page p
    ),'[]'::jsonb),'next',CASE WHEN (SELECT count(*) FROM candidates)>page_size THEN (
      SELECT (p.claim).draft_id FROM page p ORDER BY (p.claim).created_at,(p.claim).draft_id LIMIT 1
    ) END)
  );
END $$;

CREATE FUNCTION read_finance_claim(target uuid,draft uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        payload jsonb;
BEGIN
  payload := public.finance_claim_payload(target,draft,actor);
  IF payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Finance claim unavailable';
  END IF;
  RETURN payload;
END $$;

CREATE FUNCTION submit_finance_claim(
  target uuid,draft uuid,session_digest text,expected integer,approver uuid,center text,request_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        original public.expense_drafts%ROWTYPE;
        policy public.finance_workflow_policies%ROWTYPE;
        receipt public.finance_expense_events%ROWTYPE;
        existing public.finance_expense_claims%ROWTYPE;
        cap numeric;
        submitted_at timestamptz;
BEGIN
  IF draft IS NULL OR expected IS NULL OR expected<1 OR approver IS NULL OR request_key IS NULL
    OR (center IS NOT NULL AND center !~ '^[A-Z0-9][A-Z0-9_-]{0,31}$') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid finance submission';
  END IF;
  IF approver=actor THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Self-approval is unavailable';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || actor::text || request_key::text,6254));
  SELECT d.* INTO original FROM public.expense_drafts d
    WHERE d.workspace_id=target AND d.id=draft AND d.owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Expense draft unavailable'; END IF;

  SELECT e.* INTO receipt FROM public.finance_expense_events e
    WHERE e.workspace_id=target AND e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    SELECT c.* INTO existing FROM public.finance_expense_claims c WHERE c.workspace_id=target AND c.draft_id=draft;
    IF receipt.status<>'submitted' OR receipt.draft_id<>draft
      OR ROW(existing.draft_revision,existing.approver_id,existing.cost_center_code)
         IS DISTINCT FROM ROW(expected,approver,center) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense request key already used';
    END IF;
    RETURN public.finance_claim_payload(target,draft,actor);
  END IF;
  IF original.finance_locked OR original.revision<>expected THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense draft changed';
  END IF;

  SELECT p.* INTO policy FROM public.finance_workflow_policies p WHERE p.workspace_id=target FOR SHARE;
  IF NOT FOUND OR policy.receipt_policy<>'none' THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Expense submission unavailable under current policy';
  END IF;
  PERFORM public.lock_finance_approver(target,approver);
  SELECT c.max_amount INTO cap FROM public.finance_allowed_currencies c
    WHERE c.workspace_id=target AND c.currency=original.currency FOR SHARE;
  IF NOT FOUND OR original.amount>cap THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Expense currency or amount unavailable under current policy';
  END IF;
  IF center IS NULL AND policy.cost_center_required THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Cost center required';
  ELSIF center IS NOT NULL THEN
    PERFORM 1 FROM public.finance_cost_centers c WHERE c.workspace_id=target AND c.code=center AND c.active FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Cost center unavailable'; END IF;
  END IF;

  submitted_at := clock_timestamp();
  UPDATE public.expense_drafts d SET finance_locked=true WHERE d.workspace_id=target AND d.id=draft;
  INSERT INTO public.finance_expense_claims(
    workspace_id,draft_id,owner_id,approver_id,cost_center_code,draft_revision,spent_on,amount,currency,category,description,project_id,created_at,updated_at
  ) VALUES (
    target,draft,actor,approver,center,expected,original.spent_on,original.amount,original.currency,
    original.category,original.description,original.project_id,submitted_at,submitted_at
  );
  INSERT INTO public.finance_expense_events(workspace_id,draft_id,revision,actor_id,request_id,status,occurred_at)
    VALUES(target,draft,1,actor,request_key,'submitted',submitted_at);
  RETURN public.finance_claim_payload(target,draft,actor);
END $$;

CREATE FUNCTION change_finance_claim(
  target uuid,draft uuid,session_digest text,expected integer,action text,reason_text text,request_key uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        current_claim public.finance_expense_claims%ROWTYPE;
        policy public.finance_workflow_policies%ROWTYPE;
        receipt public.finance_expense_events%ROWTYPE;
        next_status text;
        reason text := nullif(btrim(reason_text),'');
        reimbursement boolean := false;
        changed_at timestamptz;
BEGIN
  next_status := CASE action
    WHEN 'approve' THEN 'approved' WHEN 'reject' THEN 'rejected' WHEN 'cancel' THEN 'cancelled' WHEN 'reimburse' THEN 'reimbursed'
  END;
  IF draft IS NULL OR expected IS NULL OR expected<1 OR next_status IS NULL OR request_key IS NULL
    OR length(reason)>1000 OR (action<>'cancel' AND reason IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid expense claim decision';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || actor::text || request_key::text,6254));
  SELECT c.* INTO current_claim FROM public.finance_expense_claims c
    WHERE c.workspace_id=target AND c.draft_id=draft AND actor IN (c.owner_id,c.approver_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Expense claim unavailable'; END IF;
  IF (action='cancel' AND actor<>current_claim.owner_id) OR (action<>'cancel' AND actor<>current_claim.approver_id) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Expense claim decision denied';
  END IF;
  IF action<>'cancel' THEN
    reimbursement := public.lock_finance_approver(target,actor);
    PERFORM public.require_workspace_module_mfa(session_digest);
    IF action='reimburse' AND NOT reimbursement THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Expense reimbursement delegation unavailable';
    END IF;
  END IF;

  SELECT p.* INTO policy FROM public.finance_workflow_policies p WHERE p.workspace_id=target FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Finance workflow unavailable'; END IF;
  SELECT e.* INTO receipt FROM public.finance_expense_events e
    WHERE e.workspace_id=target AND e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    IF receipt.draft_id<>draft OR receipt.revision-1<>expected OR receipt.status<>next_status
      OR receipt.reason IS DISTINCT FROM reason THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense request key already used';
    END IF;
    RETURN public.finance_claim_payload(target,draft,actor);
  END IF;
  IF current_claim.revision<>expected OR expected=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense claim changed';
  END IF;
  IF action<>ALL(public.allowed_finance_claim_actions(
    current_claim.status,actor=current_claim.owner_id,actor=current_claim.approver_id,
    policy.allow_cancel,policy.allow_reimbursement AND reimbursement
  )) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Expense claim transition unavailable';
  END IF;

  changed_at := clock_timestamp();
  UPDATE public.finance_expense_claims c SET status=next_status,revision=expected+1,updated_at=changed_at
    WHERE c.workspace_id=target AND c.draft_id=draft;
  INSERT INTO public.finance_expense_events(workspace_id,draft_id,revision,actor_id,request_id,status,reason,occurred_at)
    VALUES(target,draft,expected+1,actor,request_key,next_status,reason,changed_at);
  RETURN public.finance_claim_payload(target,draft,actor);
END $$;

REVOKE ALL ON FUNCTION preserve_claimed_expense_draft(),require_finance_claim_scope(uuid,text),live_finance_approvers(uuid),
  lock_finance_approver(uuid,uuid),allowed_finance_claim_actions(text,boolean,boolean,boolean,boolean),
  finance_claim_preview(finance_expense_claims,text,text),finance_claim_payload(uuid,uuid,uuid),
  finance_claim_options(uuid,text),finance_claim_queue(uuid,text,uuid,integer),
  read_finance_claim(uuid,uuid,text),submit_finance_claim(uuid,uuid,text,integer,uuid,text,uuid),
  change_finance_claim(uuid,uuid,text,integer,text,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance_claim_options(uuid,text),
  finance_claim_queue(uuid,text,uuid,integer),read_finance_claim(uuid,uuid,text),
  submit_finance_claim(uuid,uuid,text,integer,uuid,text,uuid),change_finance_claim(uuid,uuid,text,integer,text,text,uuid)
  TO dashboard_runtime;
