CREATE TABLE finance_budget_enforcement_revisions (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  enabled boolean NOT NULL,
  actor_id uuid NOT NULL REFERENCES identities,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision)
);
ALTER TABLE finance_budget_enforcement_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_budget_enforcement_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY control_finance_budget_enforcement ON finance_budget_enforcement_revisions TO CURRENT_USER USING (true);

CREATE FUNCTION finance_budget_enforcement(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE last_revision public.finance_budget_enforcement_revisions%ROWTYPE;
BEGIN
  PERFORM public.require_finance_budget_reader(target,session_digest);
  SELECT e.* INTO last_revision FROM public.finance_budget_enforcement_revisions e
    WHERE e.workspace_id=target ORDER BY e.revision DESC LIMIT 1;
  RETURN jsonb_build_object('revision',coalesce(last_revision.revision,0),
    'enabled',coalesce(last_revision.enabled,false),'can_manage',public.can_configure_finance_categories(target));
END $$;

CREATE FUNCTION change_finance_budget_enforcement(target uuid,session_digest text,expected integer,enabled_next boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
        last_revision public.finance_budget_enforcement_revisions%ROWTYPE;
        current_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  actor := public.require_finance_budget_reader(target,session_digest);
  IF public.can_configure_finance_categories(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Budget enforcement administration denied';
  END IF;
  IF expected IS NULL OR expected<0 OR expected=2147483647 OR enabled_next IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid budget enforcement';
  END IF;
  SELECT e.* INTO last_revision FROM public.finance_budget_enforcement_revisions e
    WHERE e.workspace_id=target ORDER BY e.revision DESC LIMIT 1;
  current_revision := coalesce(last_revision.revision,0);
  IF enabled_next=coalesce(last_revision.enabled,false) AND (
    expected=current_revision OR (current_revision-expected=1 AND last_revision.actor_id=actor)
  ) THEN RETURN jsonb_build_object('revision',current_revision,'enabled',enabled_next,'can_manage',true); END IF;
  IF expected<>current_revision THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Budget policy changed'; END IF;
  INSERT INTO public.finance_budget_enforcement_revisions(workspace_id,revision,enabled,actor_id)
    VALUES(target,current_revision+1,enabled_next,actor);
  RETURN jsonb_build_object('revision',current_revision+1,'enabled',enabled_next,'can_manage',true);
END $$;

CREATE FUNCTION enforce_finance_monthly_budget() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE period_start date := date_trunc('month',NEW.spent_on)::date;
        current_cap numeric;
        committed numeric;
BEGIN
  IF NEW.cost_center_code IS NULL OR (SELECT e.enabled FROM public.finance_budget_enforcement_revisions e
    WHERE e.workspace_id=NEW.workspace_id ORDER BY e.revision DESC LIMIT 1) IS NOT TRUE
  THEN RETURN NEW; END IF;
  SELECT b.cap INTO current_cap FROM public.finance_budget_revisions b
    WHERE (b.workspace_id,b.period,b.cost_center_code,b.currency)=
      (NEW.workspace_id,period_start,NEW.cost_center_code,NEW.currency)
    ORDER BY b.revision DESC LIMIT 1;
  IF current_cap IS NULL THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(
    concat_ws(':',NEW.workspace_id,to_char(period_start,'YYYY-MM'),NEW.cost_center_code,NEW.currency),5938));
  SELECT coalesce(sum(c.amount),0) INTO committed FROM public.finance_expense_claims c
    WHERE (c.workspace_id,c.cost_center_code,c.currency)=(NEW.workspace_id,NEW.cost_center_code,NEW.currency)
      AND c.spent_on>=period_start AND c.spent_on<period_start+interval '1 month'
      AND c.status IN ('submitted','approved','reimbursed');
  IF committed+NEW.amount>current_cap THEN
    RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='Expense claim exceeds the configured monthly budget';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER finance_claim_monthly_budget BEFORE INSERT ON finance_expense_claims
FOR EACH ROW WHEN (app_user_id()=NEW.owner_id) EXECUTE FUNCTION enforce_finance_monthly_budget();

REVOKE ALL ON FUNCTION finance_budget_enforcement(uuid,text),change_finance_budget_enforcement(uuid,text,integer,boolean),
  enforce_finance_monthly_budget() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance_budget_enforcement(uuid,text),change_finance_budget_enforcement(uuid,text,integer,boolean)
  TO dashboard_runtime;
