CREATE TABLE finance_recurring_expenses (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  owner_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('expense','subscription')),
  frequency text NOT NULL CHECK (frequency IN ('weekly','monthly','yearly')),
  first_on date NOT NULL CHECK (isfinite(first_on)),
  ends_on date CHECK (isfinite(ends_on) AND ends_on>=first_on),
  next_on date CHECK (isfinite(next_on) AND next_on>=first_on AND (ends_on IS NULL OR next_on<=ends_on)),
  amount numeric NOT NULL CHECK (amount>0 AND amount<1000000000000000000 AND scale(amount)<=4),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  category text NOT NULL CHECK (length(category) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (length(description) BETWEEN 1 AND 2000),
  time_zone text NOT NULL,
  stopped_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,id),
  FOREIGN KEY(workspace_id,owner_id) REFERENCES memberships,
  CHECK (stopped_at IS NULL OR next_on IS NULL)
);
CREATE INDEX finance_recurring_due ON finance_recurring_expenses(workspace_id,next_on,id) WHERE next_on IS NOT NULL;
CREATE INDEX finance_recurring_owner ON finance_recurring_expenses(workspace_id,owner_id,created_at DESC,id);

CREATE TABLE finance_recurring_occurrences (
  workspace_id uuid NOT NULL,
  schedule_id uuid NOT NULL,
  occurrence_on date NOT NULL,
  draft_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,schedule_id,occurrence_on),
  UNIQUE(workspace_id,draft_id),
  FOREIGN KEY(workspace_id,schedule_id) REFERENCES finance_recurring_expenses,
  FOREIGN KEY(workspace_id,draft_id) REFERENCES expense_drafts
);
ALTER TABLE finance_recurring_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_recurring_expenses FORCE ROW LEVEL SECURITY;
ALTER TABLE finance_recurring_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_recurring_occurrences FORCE ROW LEVEL SECURITY;
CREATE POLICY finance_recurring_operations ON finance_recurring_expenses TO CURRENT_USER USING (true);
CREATE POLICY finance_occurrence_operations ON finance_recurring_occurrences TO CURRENT_USER USING (true);
CREATE TABLE workspace_finance_processors (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  processor name NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY(workspace_id,processor)
);
ALTER TABLE workspace_finance_processors ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_finance_processors FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_finance_processors ON workspace_finance_processors TO CURRENT_USER USING (true);
CREATE POLICY read_own_finance_schedules ON finance_recurring_expenses FOR SELECT TO dashboard_runtime USING (
  owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id)
);
CREATE POLICY create_own_finance_schedule ON finance_recurring_expenses FOR INSERT TO dashboard_runtime WITH CHECK (
  owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id)
  AND next_on=first_on AND first_on BETWEEN current_date AND (current_date+interval '1 year')::date
  AND time_zone=current_setting('TimeZone') AND stopped_at IS NULL
);
CREATE POLICY stop_own_finance_schedule ON finance_recurring_expenses FOR UPDATE TO dashboard_runtime USING (
  owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id)
) WITH CHECK (
  owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id)
  AND stopped_at IS NOT NULL AND next_on IS NULL
);
GRANT SELECT, INSERT(workspace_id,id,owner_id,kind,frequency,first_on,ends_on,next_on,amount,currency,category,description,time_zone),
  UPDATE(stopped_at,next_on) ON finance_recurring_expenses TO dashboard_runtime;
CREATE POLICY generate_recurring_expense_draft ON expense_drafts FOR INSERT TO CURRENT_USER WITH CHECK (
  owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id)
);

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='dashboard_finance_processor') THEN
    CREATE ROLE dashboard_finance_processor NOLOGIN;
  END IF;
END $$;

CREATE FUNCTION select_finance_recurring_workspace(after_workspace uuid) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT r.workspace_id FROM public.finance_recurring_expenses r
  JOIN public.workspaces w ON w.id=r.workspace_id AND w.lifecycle='active'
  JOIN public.memberships m ON (m.workspace_id,m.user_id)=(r.workspace_id,r.owner_id) AND m.active
  JOIN public.identities i ON i.id=r.owner_id AND i.enabled
  JOIN public.workspace_modules feature ON feature.workspace_id=r.workspace_id AND feature.module='finance'
  JOIN public.workspace_finance_processors scope ON scope.workspace_id=r.workspace_id
    AND scope.processor=session_user AND scope.expires_at>clock_timestamp()
  WHERE r.next_on<=(clock_timestamp() AT TIME ZONE r.time_zone)::date
    AND (after_workspace IS NULL OR r.workspace_id>after_workspace)
  ORDER BY r.workspace_id LIMIT 1
$$;

CREATE FUNCTION process_finance_recurring_expenses(target uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET app.workspace_id='' SET app.user_id='' AS $$
DECLARE r public.finance_recurring_expenses%ROWTYPE;
        occurrence date;
        generated uuid;
        next_month date;
        next_day date;
        processed integer := 0;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_finance_processors g WHERE g.workspace_id=target
    AND g.processor=session_user AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Finance processor scope denied'; END IF;
  PERFORM set_config('app.workspace_id',target::text,true);
  FOR r IN
    SELECT s.* FROM public.finance_recurring_expenses s
    JOIN public.workspaces w ON w.id=s.workspace_id AND w.lifecycle='active'
    JOIN public.memberships m ON (m.workspace_id,m.user_id)=(s.workspace_id,s.owner_id) AND m.active
    JOIN public.identities i ON i.id=s.owner_id AND i.enabled
    JOIN public.workspace_modules feature ON feature.workspace_id=s.workspace_id AND feature.module='finance'
    WHERE s.workspace_id=target AND s.next_on<=(clock_timestamp() AT TIME ZONE s.time_zone)::date
    ORDER BY s.next_on,s.id LIMIT 40 FOR UPDATE OF s SKIP LOCKED
  LOOP
    PERFORM set_config('app.user_id',r.owner_id::text,true);
    IF public.permitted_workspace(target) IS NOT TRUE OR public.finance_enabled(target) IS NOT TRUE THEN CONTINUE; END IF;
    occurrence := r.next_on;
    IF NOT EXISTS (SELECT FROM public.finance_recurring_occurrences o
      WHERE (o.workspace_id,o.schedule_id,o.occurrence_on)=(target,r.id,occurrence)) THEN
      generated := gen_random_uuid();
      INSERT INTO public.expense_drafts(workspace_id,id,owner_id,spent_on,amount,currency,category,description)
        VALUES(target,generated,r.owner_id,occurrence,r.amount,r.currency,r.category,r.description);
      INSERT INTO public.finance_recurring_occurrences(workspace_id,schedule_id,occurrence_on,draft_id)
        VALUES(target,r.id,occurrence,generated);
    END IF;
    IF r.frequency='weekly' THEN
      next_day := occurrence+7;
    ELSE
      next_month := date_trunc('month',occurrence)::date
        + CASE WHEN r.frequency='monthly' THEN interval '1 month' ELSE interval '1 year' END;
      next_day := next_month+least(
        extract(day FROM r.first_on)::int,
        extract(day FROM (next_month+interval '1 month - 1 day'))::int
      )-1;
    END IF;
    UPDATE public.finance_recurring_expenses s
      SET next_on=CASE WHEN r.ends_on IS NOT NULL AND next_day>r.ends_on THEN NULL ELSE next_day END
      WHERE (s.workspace_id,s.id)=(target,r.id);
    processed := processed+1;
  END LOOP;
  RETURN processed;
END $$;

REVOKE ALL ON FUNCTION select_finance_recurring_workspace(uuid),process_finance_recurring_expenses(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION select_finance_recurring_workspace(uuid),process_finance_recurring_expenses(uuid)
  TO dashboard_finance_processor;
