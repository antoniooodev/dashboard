ALTER TABLE workspace_modules DROP CONSTRAINT workspace_modules_module_check,
  ADD CHECK (module IN ('projects','tasks','calendar','notes','storage','finance'));
ALTER TABLE create_requests DROP CONSTRAINT create_requests_operation_check,
  ADD CHECK (operation IN ('project','task','calendar_event','note','task_link','task_comment','expense'));

CREATE FUNCTION finance_enabled(target uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (SELECT FROM workspace_modules WHERE workspace_id=target AND module='finance')
$$;
REVOKE ALL ON FUNCTION finance_enabled(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION finance_enabled(uuid) TO dashboard_runtime;

CREATE POLICY finance_expense_requests ON create_requests AS RESTRICTIVE TO dashboard_runtime
  USING (operation<>'expense' OR finance_enabled(workspace_id))
  WITH CHECK (operation<>'expense' OR finance_enabled(workspace_id));

CREATE TABLE expense_drafts (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  owner_id uuid NOT NULL,
  spent_on date NOT NULL CHECK (spent_on BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
  amount numeric NOT NULL CHECK (amount>0 AND amount<1000000000000000000 AND scale(amount)<=4),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  category text NOT NULL CHECK (length(trim(category)) BETWEEN 1 AND 120),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 2000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,id),
  FOREIGN KEY (workspace_id,owner_id) REFERENCES memberships
);
CREATE INDEX expense_drafts_owner_recent ON expense_drafts(workspace_id,owner_id,created_at DESC,id DESC);
ALTER TABLE expense_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_drafts FORCE ROW LEVEL SECURITY;
CREATE POLICY personal_expense_drafts ON expense_drafts TO dashboard_runtime
  USING (owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id))
  WITH CHECK (owner_id=app_user_id() AND permitted_workspace(workspace_id) AND finance_enabled(workspace_id));
GRANT SELECT ON expense_drafts TO dashboard_runtime;
GRANT INSERT (workspace_id,id,owner_id,spent_on,amount,currency,category,description) ON expense_drafts TO dashboard_runtime;
GRANT UPDATE (spent_on,amount,currency,category,description,revision,updated_at) ON expense_drafts TO dashboard_runtime;
