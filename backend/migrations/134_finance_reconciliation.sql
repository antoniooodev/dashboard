CREATE TABLE finance_reimbursement_reconciliations (
  workspace_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  request_id uuid NOT NULL,
  paid_on date NOT NULL CHECK (isfinite(paid_on)),
  payment_reference text NOT NULL CHECK (payment_reference ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$'),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,draft_id),
  UNIQUE(workspace_id,actor_id,request_id),
  FOREIGN KEY(workspace_id,draft_id,revision) REFERENCES finance_expense_events,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE finance_reimbursement_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_reimbursement_reconciliations FORCE ROW LEVEL SECURITY;
CREATE POLICY finance_reconciliation_operations ON finance_reimbursement_reconciliations TO CURRENT_USER
  USING (permitted_workspace(workspace_id) AND finance_enabled(workspace_id))
  WITH CHECK (permitted_workspace(workspace_id) AND finance_enabled(workspace_id) AND actor_id=app_user_id());

CREATE OR REPLACE FUNCTION read_finance_claim(target uuid,draft uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        payload jsonb;
        reconciliation jsonb;
BEGIN
  payload := public.finance_claim_payload(target,draft,actor);
  IF payload IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Finance claim unavailable';
  END IF;
  IF payload->>'status'<>'reimbursed' THEN
    RETURN payload;
  END IF;
  SELECT jsonb_build_object('paid_on',r.paid_on,'reference',r.payment_reference)
    INTO reconciliation FROM public.finance_reimbursement_reconciliations r
    WHERE (r.workspace_id,r.draft_id)=(target,draft);
  RETURN payload || jsonb_build_object(
    'reconciliation',reconciliation,
    'can_reconcile',reconciliation IS NULL AND (payload->>'spent_on')::date<=current_date
      AND (payload->>'approver_id')::uuid=actor AND EXISTS (
      SELECT FROM public.live_finance_approvers(target) a
      JOIN public.finance_workflow_policies p ON p.workspace_id=target
      WHERE a.id=actor AND a.can_reimburse AND p.allow_reimbursement
    )
  );
END $$;

CREATE FUNCTION record_finance_reconciliation(target uuid,draft uuid,session_digest text,expected integer,
  payment_day date,reference text,request_key uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        claim public.finance_expense_claims%ROWTYPE;
        existing public.finance_reimbursement_reconciliations%ROWTYPE;
BEGIN
  SELECT c.* INTO claim FROM public.finance_expense_claims c
    WHERE (c.workspace_id,c.draft_id)=(target,draft) AND actor IN (c.owner_id,c.approver_id)
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Finance claim unavailable'; END IF;
  IF actor<>claim.approver_id OR public.lock_finance_approver(target,actor) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance reconciliation denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF NOT EXISTS (SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target AND p.allow_reimbursement)
    OR claim.status<>'reimbursed' THEN
    RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='Reconciliation unavailable';
  END IF;
  IF claim.revision IS DISTINCT FROM expected THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Finance claim changed';
  END IF;
  IF payment_day IS NULL OR payment_day<claim.spent_on OR payment_day>current_date OR request_key IS NULL
    OR reference IS NULL OR reference !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$' THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid reconciliation details';
  END IF;
  SELECT r.* INTO existing FROM public.finance_reimbursement_reconciliations r
    WHERE (r.workspace_id,r.draft_id)=(target,draft);
  IF FOUND THEN
    IF existing.request_id<>request_key OR existing.actor_id<>actor
      OR existing.paid_on<>payment_day OR existing.payment_reference<>reference THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Finance claim already reconciled';
    END IF;
  ELSE
    INSERT INTO public.finance_reimbursement_reconciliations
      (workspace_id,draft_id,revision,actor_id,request_id,paid_on,payment_reference)
      VALUES(target,draft,expected,actor,request_key,payment_day,reference)
      ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Finance reconciliation request key already used';
    END IF;
  END IF;
  RETURN public.read_finance_claim(target,draft,session_digest);
END $$;
REVOKE ALL ON FUNCTION record_finance_reconciliation(uuid,uuid,text,integer,date,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION record_finance_reconciliation(uuid,uuid,text,integer,date,text,uuid) TO dashboard_runtime;
