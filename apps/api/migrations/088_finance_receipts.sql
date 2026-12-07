ALTER TABLE finance_workflow_policies
  DROP CONSTRAINT finance_workflow_policies_receipt_policy_check,
  ADD CHECK (receipt_policy IN ('none','optional','required'));

ALTER TABLE note_attachments
  ADD COLUMN expense_id uuid,
  ADD FOREIGN KEY (workspace_id,expense_id) REFERENCES expense_drafts,
  DROP CONSTRAINT attachment_parent,
  ADD CONSTRAINT attachment_parent CHECK (
    num_nonnulls(page_id,folder_id,task_id,expense_id)=1
    AND (page_id IS NOT NULL OR NOT shared_with_page)
    AND (NOT shared_with_task OR (task_id IS NOT NULL AND ready AND trashed_at IS NULL))
    AND (expense_id IS NULL OR NOT purging)
  );
CREATE INDEX expense_receipt_parent ON note_attachments(workspace_id,expense_id) WHERE expense_id IS NOT NULL;

CREATE FUNCTION finance_receipt_access(target uuid,draft uuid,action text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(public.permitted_workspace(target),false) AND public.finance_enabled(target)
    AND public.storage_enabled(target) AND (
      EXISTS (SELECT FROM public.expense_drafts d
        WHERE d.workspace_id=target AND d.id=draft AND d.owner_id=public.app_user_id()
          AND (action='read' OR (NOT d.finance_locked AND (action='manage' OR (
            action='upload' AND EXISTS (SELECT FROM public.finance_workflow_policies p
              WHERE p.workspace_id=target AND p.receipt_policy IN ('optional','required'))
          )))))
      OR (action='read' AND EXISTS (
        SELECT FROM public.finance_expense_claims c
        JOIN public.live_finance_approvers(target) a ON a.id=c.approver_id
        JOIN public.finance_workflow_policies p ON p.workspace_id=c.workspace_id
        WHERE c.workspace_id=target AND c.draft_id=draft AND a.id=public.app_user_id()
      ))
    )
$$;
REVOKE ALL ON FUNCTION finance_receipt_access(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance_receipt_access(uuid,uuid,text) TO dashboard_runtime;

CREATE FUNCTION lock_finance_receipt_draft(target uuid,draft uuid,upload boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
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
    PERFORM 1 FROM public.finance_workflow_policies p
      WHERE p.workspace_id=target AND p.receipt_policy IN ('optional','required')
    FOR SHARE;
    RETURN FOUND;
  END IF;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION lock_finance_receipt_draft(uuid,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION lock_finance_receipt_draft(uuid,uuid,boolean) TO dashboard_runtime;

CREATE POLICY finance_receipt_read ON note_attachments FOR SELECT TO dashboard_runtime USING (
  expense_id IS NOT NULL AND finance_receipt_access(workspace_id,expense_id,'read')
    AND (owner_id=app_user_id() OR (ready AND trashed_at IS NULL))
);
CREATE POLICY finance_receipt_create ON note_attachments FOR INSERT TO dashboard_runtime WITH CHECK (
  expense_id IS NOT NULL AND owner_id=app_user_id() AND NOT ready AND trashed_at IS NULL
    AND finance_receipt_access(workspace_id,expense_id,'upload')
);
CREATE POLICY finance_receipt_update ON note_attachments FOR UPDATE TO dashboard_runtime USING (
  expense_id IS NOT NULL AND owner_id=app_user_id() AND finance_receipt_access(workspace_id,expense_id,'manage')
);
CREATE POLICY finance_receipt_delete ON note_attachments FOR DELETE TO dashboard_runtime USING (
  expense_id IS NOT NULL AND owner_id=app_user_id() AND NOT ready
    AND finance_receipt_access(workspace_id,expense_id,'manage')
);

CREATE FUNCTION protect_finance_receipt() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE target uuid;
        draft uuid;
        upload boolean;
BEGIN
  IF TG_OP='INSERT' THEN
    target:=NEW.workspace_id;
    draft:=NEW.expense_id;
    upload:=true;
    IF draft IS NOT NULL AND (
      NEW.ready OR NEW.trashed_at IS NOT NULL OR NEW.owner_id<>public.app_user_id()
      OR NEW.purging OR NEW.shared_with_page OR NEW.shared_with_task
      OR NEW.file_revision<>1 OR NEW.sharing_revision<>0
      OR NEW.object_id IS NOT NULL OR NEW.replacement_for IS NOT NULL OR NEW.expected_revision IS NOT NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Finance receipt must be reserved before upload';
    END IF;
  ELSE
    target:=OLD.workspace_id;
    draft:=OLD.expense_id;
    upload:=false;
    IF TG_OP='UPDATE' THEN
      IF OLD.expense_id IS DISTINCT FROM NEW.expense_id THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Finance receipt parent is immutable';
      END IF;
      IF draft IS NOT NULL AND (
        (to_jsonb(OLD)-ARRAY['ready','trashed_at']) IS DISTINCT FROM (to_jsonb(NEW)-ARRAY['ready','trashed_at'])
        OR (NEW.ready IS DISTINCT FROM OLD.ready AND (OLD.ready OR NEW.trashed_at IS NOT NULL))
        OR (NEW.trashed_at IS DISTINCT FROM OLD.trashed_at AND (
          NOT OLD.ready OR OLD.trashed_at IS NOT NULL OR NEW.trashed_at IS NULL
        ))
      ) THEN
        RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Finance receipt version is immutable';
      END IF;
      upload:=NOT OLD.ready AND NEW.ready;
    ELSIF draft IS NOT NULL AND OLD.ready THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Published Finance receipts cannot be purged';
    END IF;
  END IF;
  IF draft IS NOT NULL AND NOT public.lock_finance_receipt_draft(target,draft,upload) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Finance receipt is locked';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION protect_finance_receipt() FROM PUBLIC;
CREATE TRIGGER preserve_expense_receipt BEFORE INSERT OR UPDATE OR DELETE ON note_attachments
  FOR EACH ROW EXECUTE FUNCTION protect_finance_receipt();

-- Finance evidence has its own retention requirements. The generic worker leaves it untouched.
CREATE OR REPLACE FUNCTION reserve_retained_file(w uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE age_limit interval; selected uuid;
BEGIN
  age_limit:=public.retained_file_eligible(w);
  IF age_limit IS NULL THEN RETURN NULL; END IF;
  SELECT a.id INTO selected FROM public.note_attachments a WHERE a.workspace_id=w AND a.expense_id IS NULL AND (
    (a.ready AND a.trashed_at<=clock_timestamp()-age_limit) OR
    (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w)))
  ORDER BY coalesce(a.trashed_at,a.reserved_at),a.id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF selected IS NOT NULL THEN UPDATE public.note_attachments SET purging=true WHERE workspace_id=w AND id=selected AND ready; END IF;
  RETURN selected;
END $$;

CREATE OR REPLACE FUNCTION lock_retained_object(w uuid,file uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE age_limit interval; object_key text;
BEGIN
  age_limit:=public.retained_file_eligible(w);
  IF age_limit IS NULL THEN RETURN NULL; END IF;
  SELECT CASE WHEN a.task_id IS NOT NULL THEN concat_ws('/',w,'tasks',a.task_id,a.id)
    WHEN a.folder_id IS NOT NULL THEN concat_ws('/',w,'folders',a.folder_id,a.object_id)
    ELSE concat_ws('/',w,a.page_id,a.id) END
  INTO object_key FROM public.note_attachments a WHERE a.workspace_id=w AND a.id=file AND a.expense_id IS NULL AND (
    (a.purging AND a.trashed_at<=clock_timestamp()-age_limit) OR
    (NOT a.ready AND a.reserved_at<=public.pending_upload_cutoff(w))) FOR UPDATE;
  RETURN object_key;
END $$;

DROP FUNCTION submit_finance_claim(uuid,uuid,text,integer,uuid,text,uuid);

CREATE FUNCTION submit_finance_claim(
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

REVOKE ALL ON FUNCTION submit_finance_claim(uuid,uuid,text,integer,uuid,text,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION submit_finance_claim(uuid,uuid,text,integer,uuid,text,uuid,boolean) TO dashboard_runtime;

CREATE OR REPLACE FUNCTION managed_attachment_usage_details(target uuid) RETURNS TABLE(used_bytes bigint,quota_bytes bigint,categories jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT totals.used_bytes,q.quota_bytes,totals.categories
 FROM public.managed_storage_quota(target) q
 CROSS JOIN LATERAL (
  WITH classified AS (
   SELECT CASE WHEN a.page_id IS NOT NULL THEN 'notes'
               WHEN a.task_id IS NOT NULL THEN 'tasks'
               WHEN a.expense_id IS NOT NULL THEN 'finance' ELSE 'library' END AS category,
    a.size_bytes,a.ready,a.trashed_at
   FROM public.note_attachments a WHERE a.workspace_id=q.workspace_id
  ), breakdown AS (
   SELECT category,sum(size_bytes) AS used_bytes,
    sum(size_bytes) FILTER(WHERE ready AND trashed_at IS NULL) AS active_bytes,
    sum(size_bytes) FILTER(WHERE NOT ready) AS reserved_bytes,
    sum(size_bytes) FILTER(WHERE ready AND trashed_at IS NOT NULL) AS trash_bytes
   FROM classified GROUP BY category
  )
  SELECT coalesce(sum(b.used_bytes),0)::bigint AS used_bytes,
   jsonb_agg(jsonb_build_object(
    'category',kind.category,
    'used_bytes',coalesce(b.used_bytes,0)::text,
    'active_bytes',coalesce(b.active_bytes,0)::text,
    'reserved_bytes',coalesce(b.reserved_bytes,0)::text,
    'trash_bytes',coalesce(b.trash_bytes,0)::text
   ) ORDER BY kind.position) AS categories
  FROM (VALUES ('notes',1),('tasks',2),('library',3),('finance',4)) AS kind(category,position)
  LEFT JOIN breakdown b USING(category)
  WHERE kind.category<>'finance' OR b.category IS NOT NULL
 ) totals
$$;
