CREATE TABLE finance_approval_tier_revisions (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  currency text NOT NULL CHECK (currency COLLATE "C" ~ '^[A-Z]{3}$'),
  revision integer NOT NULL CHECK (revision>0),
  minimum numeric CHECK (minimum>0 AND minimum<1000000000000000000 AND scale(minimum)<=4),
  reviewers uuid[] NOT NULL CHECK (cardinality(reviewers)<=8 AND array_position(reviewers,NULL) IS NULL),
  actor_id uuid NOT NULL REFERENCES identities,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,currency,revision),
  CHECK ((minimum IS NULL)=(cardinality(reviewers)=0))
);
ALTER TABLE finance_approval_tier_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_approval_tier_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY control_finance_approval_tiers ON finance_approval_tier_revisions TO CURRENT_USER USING (true);

ALTER TABLE finance_expense_claims
  ADD COLUMN initial_approver_id uuid,
  ADD COLUMN second_reviewers uuid[],
  ADD FOREIGN KEY (workspace_id,initial_approver_id) REFERENCES memberships,
  ADD CHECK ((initial_approver_id IS NULL)=(second_reviewers IS NULL)),
  ADD CHECK (initial_approver_id<>owner_id),
  ADD CHECK (cardinality(second_reviewers) BETWEEN 1 AND 8 AND array_position(second_reviewers,NULL) IS NULL);

ALTER TABLE finance_expense_events
  ADD COLUMN approval_advanced boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT approval_advanced OR (status='submitted' AND reason IS NOT NULL AND revision>1));

CREATE FUNCTION read_finance_approval_tiers(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_finance_budget_reader(target,session_digest);
  RETURN jsonb_build_object(
    'can_manage',public.can_configure_finance_categories(target),
    'approvers',CASE WHEN public.can_configure_finance_categories(target) THEN (
      SELECT coalesce(jsonb_agg(jsonb_build_object('id',a.id,'name',a.name) ORDER BY a.name,a.id),'[]'::jsonb)
      FROM public.live_finance_approvers(target) a
    ) ELSE '[]'::jsonb END,
    'rules',coalesce((
      SELECT jsonb_agg(jsonb_build_object('currency',c.currency,'revision',coalesce(r.revision,0),
        'minimum',trim_scale(r.minimum)::text,'reviewers',
        CASE WHEN public.can_configure_finance_categories(target) THEN coalesce(r.reviewers,ARRAY[]::uuid[]) ELSE ARRAY[]::uuid[] END
      ) ORDER BY c.currency)
      FROM public.finance_allowed_currencies c
      LEFT JOIN LATERAL (
        SELECT e.revision,e.minimum,e.reviewers FROM public.finance_approval_tier_revisions e
        WHERE (e.workspace_id,e.currency)=(c.workspace_id,c.currency)
        ORDER BY e.revision DESC LIMIT 1
      ) r ON true
      WHERE c.workspace_id=target
    ),'[]'::jsonb)
  );
END $$;

CREATE FUNCTION change_finance_approval_tier(
  target uuid,session_digest text,code text,expected integer,threshold numeric,reviewer_ids uuid[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
        reviewer_list uuid[];
        previous public.finance_approval_tier_revisions%ROWTYPE;
        prior_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  actor := public.require_finance_budget_reader(target,session_digest);
  IF public.can_configure_finance_categories(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Approval policy administration denied';
  END IF;
  SELECT ARRAY(SELECT DISTINCT id FROM unnest(reviewer_ids) AS candidate(id) ORDER BY id) INTO reviewer_list;
  IF expected IS NULL OR expected<0 OR expected=2147483647 OR reviewer_ids IS NULL
    OR cardinality(reviewer_ids)>8 OR cardinality(reviewer_ids)<>cardinality(reviewer_list)
    OR array_position(reviewer_list,NULL) IS NOT NULL OR (threshold IS NULL)<>(cardinality(reviewer_list)=0)
    OR (threshold IS NOT NULL AND (threshold<=0 OR threshold>=1000000000000000000 OR scale(threshold)>4))
    OR NOT EXISTS (SELECT FROM public.finance_allowed_currencies c
      WHERE (c.workspace_id,c.currency)=(target,code) AND (threshold IS NULL OR c.max_amount IS NULL OR threshold<=c.max_amount))
  THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid approval tier'; END IF;

  SELECT e.* INTO previous FROM public.finance_approval_tier_revisions e
    WHERE (e.workspace_id,e.currency)=(target,code) ORDER BY revision DESC LIMIT 1;
  prior_revision := coalesce(previous.revision,0);
  IF previous.minimum IS NOT DISTINCT FROM threshold AND coalesce(previous.reviewers,ARRAY[]::uuid[])=reviewer_list
    AND (prior_revision=expected OR (prior_revision-expected=1 AND previous.actor_id=actor))
  THEN RETURN public.read_finance_approval_tiers(target,session_digest); END IF;
  IF prior_revision<>expected THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Approval policy changed'; END IF;
  PERFORM public.lock_finance_approver(target,id) FROM unnest(reviewer_list) AS candidate(id);
  INSERT INTO public.finance_approval_tier_revisions(workspace_id,currency,revision,minimum,reviewers,actor_id)
    VALUES(target,code,prior_revision+1,threshold,reviewer_list,actor);
  RETURN public.read_finance_approval_tiers(target,session_digest);
END $$;

CREATE FUNCTION finance_second_reviewer(target uuid,claimant uuid,first_reviewer uuid,candidates uuid[]) RETURNS uuid
LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
  SELECT a.id FROM public.live_finance_approvers(target) a
  WHERE a.id=ANY(candidates) AND a.id NOT IN (claimant,first_reviewer)
  ORDER BY a.id LIMIT 1
$$;

CREATE FUNCTION assign_finance_approval_tier() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE rule public.finance_approval_tier_revisions%ROWTYPE;
BEGIN
  SELECT t.* INTO rule FROM public.finance_approval_tier_revisions t
    WHERE (t.workspace_id,t.currency)=(NEW.workspace_id,NEW.currency)
    ORDER BY t.revision DESC LIMIT 1;
  IF rule.minimum IS NOT NULL AND NEW.amount>=rule.minimum THEN
    IF public.finance_second_reviewer(NEW.workspace_id,NEW.owner_id,NEW.approver_id,rule.reviewers) IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='No independent second approver is available';
    END IF;
    NEW.initial_approver_id := NEW.approver_id;
    NEW.second_reviewers := rule.reviewers;
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER finance_claim_approval_tier BEFORE INSERT ON finance_expense_claims
FOR EACH ROW WHEN (app_user_id()=NEW.owner_id) EXECUTE FUNCTION assign_finance_approval_tier();

REVOKE ALL ON FUNCTION read_finance_approval_tiers(uuid,text),
  change_finance_approval_tier(uuid,text,text,integer,numeric,uuid[]),
  finance_second_reviewer(uuid,uuid,uuid,uuid[]),assign_finance_approval_tier() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_finance_approval_tiers(uuid,text),
  change_finance_approval_tier(uuid,text,text,integer,numeric,uuid[]) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION finance_claim_preview(claim public.finance_expense_claims,owner_name text,approver_name text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
  SELECT jsonb_build_object(
    'id',claim.draft_id,'owner_id',claim.owner_id,'approver_id',claim.approver_id,
    'owner_name',owner_name,'approver_name',approver_name,'cost_center_code',claim.cost_center_code,
    'status',claim.status,'revision',claim.revision,'spent_on',claim.spent_on,'amount',trim_scale(claim.amount)::text,
    'currency',claim.currency,'category',claim.category,'description',claim.description,
    'updated_at',claim.updated_at
  ) || CASE WHEN claim.initial_approver_id IS NOT NULL THEN
    jsonb_build_object('approval_stage',CASE WHEN claim.approver_id=claim.initial_approver_id THEN 1 ELSE 2 END)
  ELSE '{}'::jsonb END
$$;

CREATE OR REPLACE FUNCTION finance_claim_payload(target uuid,draft uuid,actor uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
  SELECT public.finance_claim_preview(c,o.name,a.name) || jsonb_build_object(
    'actions',public.allowed_finance_claim_actions(
      c.status,c.owner_id=actor,approval.id IS NOT NULL AND p.workspace_id IS NOT NULL,p.allow_cancel,
      p.allow_reimbursement AND approval.can_reimburse
    ),
    'history',coalesce((
      SELECT jsonb_agg(jsonb_build_object('revision',e.revision,'status',e.status,
        'actor_id',e.actor_id,'reason',e.reason,'occurred_at',e.occurred_at)
        || CASE WHEN e.approval_advanced THEN '{"approval_advanced":true}'::jsonb ELSE '{}'::jsonb END ORDER BY e.revision)
      FROM public.finance_expense_events e WHERE e.workspace_id=c.workspace_id AND e.draft_id=c.draft_id
    ),'[]'::jsonb)
  ) || CASE WHEN c.owner_id=actor AND c.status IN ('rejected','cancelled') THEN
    jsonb_build_object('reopening',jsonb_build_object(
      'can_reopen',p.allow_reopen IS TRUE AND r.successor_draft_id IS NULL,
      'draft_id',r.successor_draft_id,
      'has_claim',successor.draft_id IS NOT NULL
    ))
  ELSE '{}'::jsonb END
  FROM public.finance_expense_claims c
  JOIN public.identities o ON o.id=c.owner_id
  JOIN public.identities a ON a.id=c.approver_id
  LEFT JOIN public.finance_workflow_policies p ON p.workspace_id=c.workspace_id
  LEFT JOIN public.live_finance_approvers(target) approval ON approval.id=actor AND approval.id=c.approver_id
  LEFT JOIN public.finance_claim_reopenings r
    ON r.workspace_id=c.workspace_id AND r.source_claim_id=c.draft_id AND r.owner_id=actor
  LEFT JOIN public.finance_expense_claims successor
    ON successor.workspace_id=r.workspace_id AND successor.draft_id=r.successor_draft_id AND successor.owner_id=actor
  WHERE c.workspace_id=target AND c.draft_id=draft
    AND (c.owner_id=actor OR (p.workspace_id IS NOT NULL AND approval.id IS NOT NULL))
$$;

CREATE OR REPLACE FUNCTION submit_finance_claim(
  target uuid,draft uuid,session_digest text,expected integer,approver uuid,center text,request_key uuid,
  storage_configured boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        original public.expense_drafts%ROWTYPE;
        policy public.finance_workflow_policies%ROWTYPE;
        receipt public.finance_expense_events%ROWTYPE;
        existing public.finance_expense_claims%ROWTYPE;
        cap numeric;
        submitted_at timestamptz;
        has_receipt boolean;
        has_pending boolean;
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
      OR ROW(existing.draft_revision,coalesce(existing.initial_approver_id,existing.approver_id),existing.cost_center_code)
         IS DISTINCT FROM ROW(expected,approver,center) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense request key already used';
    END IF;
    RETURN public.finance_claim_payload(target,draft,actor);
  END IF;
  IF original.finance_locked OR original.revision<>expected THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense draft changed';
  END IF;

  SELECT p.* INTO policy FROM public.finance_workflow_policies p WHERE p.workspace_id=target FOR SHARE;
  IF NOT FOUND OR (policy.receipt_policy<>'none' AND (storage_configured IS NOT TRUE OR NOT public.storage_enabled(target))) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Expense submission unavailable under current policy';
  END IF;
  SELECT coalesce(bool_or(a.ready),false),coalesce(bool_or(NOT a.ready),false)
  INTO has_receipt,has_pending
  FROM public.note_attachments a
  WHERE a.workspace_id=target AND a.expense_id=draft AND a.owner_id=actor
    AND a.trashed_at IS NULL AND NOT a.purging;
  IF has_pending OR (policy.receipt_policy='required' AND NOT has_receipt)
    OR (policy.receipt_policy='none' AND has_receipt) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Expense receipts do not satisfy the current policy';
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

CREATE OR REPLACE FUNCTION change_finance_claim(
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
        next_reviewer uuid;
        advancing boolean := false;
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
    WHERE c.workspace_id=target AND c.draft_id=draft
      AND actor IN (c.owner_id,c.approver_id,c.initial_approver_id) FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Expense claim unavailable'; END IF;
  SELECT e.* INTO receipt FROM public.finance_expense_events e
    WHERE e.workspace_id=target AND e.actor_id=actor AND e.request_id=request_key;
  IF receipt.approval_advanced AND receipt.draft_id=draft AND receipt.revision-1=expected
    AND action='approve' AND receipt.reason IS NOT DISTINCT FROM reason THEN
    PERFORM public.lock_finance_approver(target,actor);
    PERFORM public.require_workspace_module_mfa(session_digest);
    RETURN jsonb_build_object('approval_advanced',true,'revision',receipt.revision);
  END IF;
  IF actor=current_claim.initial_approver_id AND actor<>current_claim.approver_id THEN
    IF receipt.approval_advanced THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Expense request key already used';
    END IF;
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Finance claim unavailable';
  END IF;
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
  IF receipt.request_id IS NOT NULL THEN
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

  IF action='approve' AND current_claim.approver_id=current_claim.initial_approver_id THEN
    next_reviewer := public.finance_second_reviewer(target,current_claim.owner_id,actor,current_claim.second_reviewers);
    IF next_reviewer IS NULL THEN
      RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='No independent second approver is available';
    END IF;
    PERFORM public.lock_finance_approver(target,next_reviewer);
    next_status := 'submitted';
    advancing := true;
  END IF;

  changed_at := clock_timestamp();
  UPDATE public.finance_expense_claims c
    SET status=next_status,revision=expected+1,updated_at=changed_at,approver_id=coalesce(next_reviewer,c.approver_id)
    WHERE c.workspace_id=target AND c.draft_id=draft;
  INSERT INTO public.finance_expense_events
    (workspace_id,draft_id,revision,actor_id,request_id,status,reason,occurred_at,approval_advanced)
    VALUES(target,draft,expected+1,actor,request_key,next_status,reason,changed_at,advancing);
  IF advancing THEN RETURN jsonb_build_object('approval_advanced',true,'revision',expected+1); END IF;
  RETURN public.finance_claim_payload(target,draft,actor);
END $$;

CREATE OR REPLACE FUNCTION visible_finance_notices(target uuid,session_digest text)
RETURNS TABLE(id uuid,claim_id uuid,kind text,occurred_at timestamptz,is_read boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
BEGIN
  IF NOT public.finance_enabled(target) THEN RETURN; END IF;
  actor := public.require_finance_claim_scope(target,session_digest);
  IF EXISTS (
    SELECT FROM public.profile_preferences p WHERE p.user_id=actor AND NOT p.finance_notices
  ) THEN RETURN; END IF;
  RETURN QUERY
  SELECT e.notice_id,c.draft_id,'expense_' || e.status,e.occurred_at,r.notice_id IS NOT NULL
  FROM public.finance_expense_claims c
  JOIN public.finance_expense_events e ON e.workspace_id=c.workspace_id AND e.draft_id=c.draft_id
  LEFT JOIN public.finance_notice_reads r ON r.workspace_id=e.workspace_id AND r.notice_id=e.notice_id AND r.user_id=actor
  WHERE c.workspace_id=target AND e.actor_id<>actor AND (
    (c.owner_id=actor AND e.status IN ('approved','rejected','reimbursed'))
    OR (
      c.approver_id=actor AND e.status IN ('submitted','cancelled')
      AND (e.status<>'submitted' OR e.approval_advanced=(c.initial_approver_id IS NOT NULL AND c.approver_id<>c.initial_approver_id))
      AND EXISTS(SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
      AND EXISTS(SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor)
    )
  );
END $$;
