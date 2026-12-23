ALTER TABLE profile_preferences ADD COLUMN finance_notices boolean NOT NULL DEFAULT true;
GRANT UPDATE(finance_notices) ON profile_preferences TO dashboard_runtime;

ALTER TABLE finance_expense_events ADD COLUMN notice_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE finance_expense_events ADD UNIQUE (workspace_id,notice_id);
CREATE INDEX finance_expense_claims_owner ON finance_expense_claims(workspace_id,owner_id,draft_id);

CREATE TABLE finance_notice_reads (
  workspace_id uuid NOT NULL,
  notice_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (workspace_id,notice_id,user_id),
  FOREIGN KEY (workspace_id,notice_id) REFERENCES finance_expense_events(workspace_id,notice_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);
ALTER TABLE finance_notice_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_notice_reads FORCE ROW LEVEL SECURITY;
CREATE POLICY own_finance_notice_reads ON finance_notice_reads TO CURRENT_USER
  USING(user_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id))
  WITH CHECK(user_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));

CREATE FUNCTION visible_finance_notices(target uuid,session_digest text)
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
      AND EXISTS(SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
      AND EXISTS(SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor)
    )
  );
END $$;

CREATE FUNCTION acknowledge_finance_notice(target uuid,notice uuid,session_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NOT EXISTS(SELECT FROM public.visible_finance_notices(target,session_digest) n WHERE n.id=notice)
    THEN RETURN false; END IF;
  INSERT INTO public.finance_notice_reads(workspace_id,notice_id,user_id)
    VALUES(target,notice,public.app_user_id()) ON CONFLICT DO NOTHING;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION visible_finance_notices(uuid,text),acknowledge_finance_notice(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION visible_finance_notices(uuid,text),acknowledge_finance_notice(uuid,uuid,text) TO dashboard_runtime;
