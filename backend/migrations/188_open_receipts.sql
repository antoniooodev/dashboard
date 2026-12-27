-- A workspace that has no claim rules yet lets people keep documents with
-- their own expenses. Rules that say "none" still forbid it.
CREATE OR REPLACE FUNCTION finance_receipt_access(target uuid,draft uuid,action text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(public.permitted_workspace(target),false) AND public.finance_enabled(target)
    AND public.storage_enabled(target) AND (
      EXISTS (SELECT FROM public.expense_drafts d
        WHERE d.workspace_id=target AND d.id=draft AND d.owner_id=public.app_user_id()
          AND (action='read' OR (NOT d.finance_locked AND (action='manage' OR (
            action='upload' AND NOT EXISTS (SELECT FROM public.finance_workflow_policies p
              WHERE p.workspace_id=target AND p.receipt_policy='none')
          )))))
      OR (action='read' AND EXISTS (
        SELECT FROM public.finance_expense_claims c
        JOIN public.live_finance_approvers(target) a ON a.id=c.approver_id
        JOIN public.finance_workflow_policies p ON p.workspace_id=c.workspace_id
        WHERE c.workspace_id=target AND c.draft_id=draft AND a.id=public.app_user_id()
      ))
    )
$$;

CREATE OR REPLACE FUNCTION lock_finance_receipt_draft(target uuid,draft uuid,upload boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE rule text;
BEGIN
  IF NOT public.finance_receipt_access(target,draft,CASE WHEN upload THEN 'upload' ELSE 'manage' END) THEN
    RETURN false;
  END IF;
  PERFORM 1 FROM public.expense_drafts d
    WHERE d.workspace_id=target AND d.id=draft AND d.owner_id=public.app_user_id()
      AND NOT d.finance_locked
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF upload THEN
    SELECT p.receipt_policy INTO rule FROM public.finance_workflow_policies p
      WHERE p.workspace_id=target FOR SHARE;
    RETURN rule IS DISTINCT FROM 'none';
  END IF;
  RETURN true;
END $$;
