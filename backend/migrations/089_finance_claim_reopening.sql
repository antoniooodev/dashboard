ALTER TABLE finance_workflow_policies ADD COLUMN allow_reopen boolean NOT NULL DEFAULT false;

ALTER TABLE expense_drafts
  ADD CONSTRAINT expense_draft_owner_key UNIQUE (workspace_id,id,owner_id);
ALTER TABLE finance_expense_claims
  ADD CONSTRAINT finance_claim_owner_key UNIQUE (workspace_id,draft_id,owner_id);

CREATE TABLE finance_claim_reopenings (
  workspace_id uuid NOT NULL,
  source_claim_id uuid NOT NULL,
  successor_draft_id uuid NOT NULL CHECK (successor_draft_id<>source_claim_id),
  owner_id uuid NOT NULL,
  source_revision integer NOT NULL CHECK (source_revision>0),
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,source_claim_id),
  UNIQUE (workspace_id,successor_draft_id),
  UNIQUE (workspace_id,owner_id,request_id),
  FOREIGN KEY (workspace_id,source_claim_id,owner_id)
    REFERENCES finance_expense_claims(workspace_id,draft_id,owner_id),
  FOREIGN KEY (workspace_id,successor_draft_id,owner_id)
    REFERENCES expense_drafts(workspace_id,id,owner_id)
);
ALTER TABLE finance_claim_reopenings ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_claim_reopenings FORCE ROW LEVEL SECURITY;
CREATE POLICY read_own_finance_reopening ON finance_claim_reopenings FOR SELECT TO CURRENT_USER
  USING(owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
CREATE POLICY append_own_finance_reopening ON finance_claim_reopenings FOR INSERT TO CURRENT_USER
  WITH CHECK(owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));

CREATE OR REPLACE FUNCTION finance_claim_payload(target uuid,draft uuid,actor uuid) RETURNS jsonb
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

CREATE FUNCTION reopen_finance_claim(target uuid,claim_id uuid,session_digest text,expected integer,request_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        original public.finance_expense_claims%ROWTYPE;
        receipt public.finance_claim_reopenings%ROWTYPE;
        successor uuid;
        project uuid;
BEGIN
  IF claim_id IS NULL OR expected IS NULL OR expected<1 OR request_key IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid finance reopening';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || actor::text || request_key::text,6254));
  SELECT c.* INTO original FROM public.finance_expense_claims c
    WHERE c.workspace_id=target AND c.draft_id=claim_id AND c.owner_id=actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Expense claim unavailable'; END IF;

  SELECT r.* INTO receipt FROM public.finance_claim_reopenings r
    WHERE r.workspace_id=target AND r.owner_id=actor AND r.request_id=request_key;
  IF FOUND THEN
    IF receipt.source_claim_id<>claim_id OR receipt.source_revision<>expected THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Finance reopening key already used';
    END IF;
    successor:=receipt.successor_draft_id;
  ELSE
    IF original.revision<>expected OR EXISTS(
      SELECT FROM public.finance_claim_reopenings r WHERE r.workspace_id=target AND r.source_claim_id=claim_id
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Expense claim reopened or changed';
    END IF;
    IF original.status NOT IN ('rejected','cancelled') THEN
      RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Finance reopening unavailable';
    END IF;
    PERFORM 1 FROM public.finance_workflow_policies p
      WHERE p.workspace_id=target AND p.allow_reopen FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Finance reopening unavailable'; END IF;

    IF original.project_id IS NOT NULL AND public.workspace_module_enabled(target,'projects') THEN
      SELECT p.id INTO project FROM public.projects p
        WHERE p.workspace_id=target AND p.id=original.project_id;
    END IF;
    successor:=gen_random_uuid();
    INSERT INTO public.expense_drafts(workspace_id,id,owner_id,spent_on,amount,currency,category,description,project_id)
      VALUES(target,successor,actor,original.spent_on,original.amount,original.currency,original.category,original.description,project);
    INSERT INTO public.finance_claim_reopenings(workspace_id,source_claim_id,successor_draft_id,owner_id,source_revision,request_id)
      VALUES(target,claim_id,successor,actor,expected,request_key);
  END IF;

  RETURN jsonb_build_object('id',successor,'has_claim',EXISTS(
    SELECT FROM public.finance_expense_claims c WHERE c.workspace_id=target AND c.draft_id=successor AND c.owner_id=actor
  ));
END $$;

REVOKE ALL ON FUNCTION reopen_finance_claim(uuid,uuid,text,integer,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION reopen_finance_claim(uuid,uuid,text,integer,uuid) TO dashboard_runtime;
