-- The review queue lists decided claims too, so its first page can miss an old
-- claim that still waits. This reads only the claims the actor must decide.
CREATE FUNCTION finance_claims_awaiting(target uuid,session_digest text,page_size integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
BEGIN
  IF page_size IS NULL OR page_size<1 OR page_size>50 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid finance queue limit';
  END IF;
  RETURN (
    WITH waiting AS MATERIALIZED (
      SELECT c AS claim FROM public.finance_expense_claims c
      WHERE c.workspace_id=target AND c.approver_id=actor AND c.status='submitted'
        AND EXISTS (SELECT FROM public.live_finance_approvers(target) a WHERE a.id=actor)
        AND EXISTS (SELECT FROM public.finance_workflow_policies p WHERE p.workspace_id=target)
    )
    SELECT jsonb_build_object('total',(SELECT count(*) FROM waiting),'items',coalesce((
      SELECT jsonb_agg(public.finance_claim_preview(p.claim,o.name,a.name)
        ORDER BY (p.claim).created_at,(p.claim).draft_id)
      FROM (SELECT claim FROM waiting ORDER BY (claim).created_at,(claim).draft_id LIMIT page_size) p
      JOIN public.identities o ON o.id=(p.claim).owner_id
      JOIN public.identities a ON a.id=(p.claim).approver_id
    ),'[]'::jsonb))
  );
END $$;
REVOKE ALL ON FUNCTION finance_claims_awaiting(uuid,text,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance_claims_awaiting(uuid,text,integer) TO dashboard_runtime;

CREATE INDEX task_work_logs_awaiting ON task_work_logs(workspace_id,review_project_id,created_at,id)
  WHERE decision IS NULL AND review_project_id IS NOT NULL;
