CREATE TABLE finance_budget_revisions (
  workspace_id uuid NOT NULL,
  period date NOT NULL CHECK (isfinite(period) AND extract(day FROM period)=1),
  cost_center_code text NOT NULL,
  currency text NOT NULL,
  revision integer NOT NULL CHECK (revision>0),
  cap numeric CHECK (cap>0 AND cap<1000000000000000000 AND scale(cap)<=4),
  actor_id uuid NOT NULL REFERENCES identities,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,period,cost_center_code,currency,revision),
  FOREIGN KEY(workspace_id,cost_center_code) REFERENCES finance_cost_centers
);
ALTER TABLE finance_budget_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_budget_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY control_finance_budget_revisions ON finance_budget_revisions TO CURRENT_USER USING (true);

CREATE FUNCTION require_finance_budget_reader(target uuid,session_digest text) RETURNS uuid
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
BEGIN
  PERFORM 1 FROM public.finance_report_readers g WHERE g.workspace_id=target AND g.user_id=actor
    AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance budget report denied'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN actor;
END $$;

CREATE FUNCTION read_finance_budgets(target uuid,session_digest text,month_start date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_finance_budget_reader(target,session_digest);
  IF month_start IS NULL OR NOT isfinite(month_start) OR extract(day FROM month_start)<>1 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid budget period';
  END IF;
  RETURN (
    WITH current_limits AS (
      SELECT DISTINCT ON (b.cost_center_code,b.currency) b.cost_center_code,b.currency,b.revision,b.cap
      FROM public.finance_budget_revisions b
      WHERE b.workspace_id=target AND b.period=month_start
      ORDER BY b.cost_center_code,b.currency,b.revision DESC
    ), claims AS (
      SELECT c.cost_center_code,c.currency,sum(c.amount) AS committed
      FROM public.finance_expense_claims c
      WHERE c.workspace_id=target AND c.spent_on>=month_start AND c.spent_on<month_start+interval '1 month'
        AND c.status IN ('submitted','approved','reimbursed') AND c.cost_center_code IS NOT NULL
      GROUP BY c.cost_center_code,c.currency
    )
    SELECT jsonb_build_object(
      'can_manage',public.can_configure_finance_categories(target),
      'centers',coalesce((SELECT jsonb_agg(jsonb_build_object('code',c.code,'name',c.name) ORDER BY c.name,c.code)
        FROM public.finance_cost_centers c WHERE c.workspace_id=target AND c.active),'[]'::jsonb),
      'currencies',coalesce((SELECT jsonb_agg(c.currency ORDER BY c.currency)
        FROM public.finance_allowed_currencies c WHERE c.workspace_id=target),'[]'::jsonb),
      'items',coalesce((SELECT jsonb_agg(to_jsonb(row) ORDER BY row.cost_center_code,row.currency) FROM (
        SELECT b.cost_center_code,b.currency,b.revision,trim_scale(b.cap)::text AS cap,
          trim_scale(coalesce(c.committed,0))::text AS committed,
          trim_scale(b.cap-coalesce(c.committed,0))::text AS remaining
        FROM current_limits b LEFT JOIN claims c USING(cost_center_code,currency)
      ) row),'[]'::jsonb)
    )
  );
END $$;

CREATE FUNCTION change_finance_budget(
  target uuid,session_digest text,month_start date,center text,code text,expected integer,amount numeric
) RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid;
        previous public.finance_budget_revisions%ROWTYPE;
        current_revision integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  actor := public.require_finance_budget_reader(target,session_digest);
  IF public.can_configure_finance_categories(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance budget administration denied';
  END IF;
  IF month_start IS NULL OR NOT isfinite(month_start) OR extract(day FROM month_start)<>1 OR expected IS NULL
    OR expected<0 OR expected=2147483647 OR (amount IS NOT NULL AND (
      amount<=0 OR amount>=1000000000000000000 OR scale(amount)>4
    )) OR NOT EXISTS (
      SELECT FROM public.finance_cost_centers c WHERE c.workspace_id=target AND c.code=center AND c.active
    ) OR NOT EXISTS (
      SELECT FROM public.finance_allowed_currencies c WHERE c.workspace_id=target AND c.currency=code
    ) THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid finance budget'; END IF;
  SELECT b.* INTO previous FROM public.finance_budget_revisions b
    WHERE (b.workspace_id,b.period,b.cost_center_code,b.currency)=(target,month_start,center,code)
    ORDER BY b.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  IF previous.cap IS NOT DISTINCT FROM amount AND (
    expected=current_revision OR (current_revision-expected=1 AND previous.actor_id=actor)
  ) THEN RETURN current_revision; END IF;
  IF expected<>current_revision THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Finance budget changed'; END IF;
  IF current_revision=0 AND (
    SELECT count(DISTINCT (b.cost_center_code,b.currency)) FROM public.finance_budget_revisions b
    WHERE b.workspace_id=target AND b.period=month_start
  )>=100 THEN RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='Finance budget limit reached'; END IF;
  INSERT INTO public.finance_budget_revisions(workspace_id,period,cost_center_code,currency,revision,cap,actor_id)
    VALUES(target,month_start,center,code,current_revision+1,amount,actor);
  RETURN current_revision+1;
END $$;

REVOKE ALL ON FUNCTION require_finance_budget_reader(uuid,text),read_finance_budgets(uuid,text,date),
  change_finance_budget(uuid,text,date,text,text,integer,numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_finance_budgets(uuid,text,date),change_finance_budget(uuid,text,date,text,text,integer,numeric)
  TO dashboard_runtime;
