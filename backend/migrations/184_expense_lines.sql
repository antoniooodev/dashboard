-- The products and charges behind one expense, such as an order read from a spreadsheet.
-- Their amounts add up to the amount that the expense had when they were saved.
CREATE TABLE expense_lines (
  workspace_id uuid NOT NULL,
  expense_id uuid NOT NULL,
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 499),
  kind text NOT NULL CHECK (kind IN ('item','charge','discount','tax')),
  description text NOT NULL CHECK (length(trim(description)) BETWEEN 1 AND 300),
  category text NOT NULL CHECK (length(trim(category)) BETWEEN 1 AND 120),
  code text CHECK (length(trim(code)) BETWEEN 1 AND 60),
  quantity numeric CHECK (quantity>0 AND quantity<1000000000000 AND scale(quantity)<=4),
  unit_price numeric CHECK (abs(unit_price)<1000000000000000000 AND scale(unit_price)<=6),
  tax_rate numeric CHECK (tax_rate BETWEEN 0 AND 100 AND scale(tax_rate)<=2),
  amount numeric NOT NULL CHECK (abs(amount)<1000000000000000000 AND scale(amount)<=4),
  PRIMARY KEY(workspace_id,expense_id,position),
  FOREIGN KEY(workspace_id,expense_id) REFERENCES expense_drafts ON DELETE CASCADE
);
ALTER TABLE expense_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE expense_lines FORCE ROW LEVEL SECURITY;
CREATE POLICY control_expense_lines ON expense_lines TO CURRENT_USER USING (true);

-- The author, and whoever is asked to approve the claim, read the lines.
CREATE FUNCTION can_read_expense_lines(target uuid,draft uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce(public.permitted_workspace(target),false) AND public.finance_enabled(target) AND (
    EXISTS (SELECT FROM public.expense_drafts d
      WHERE (d.workspace_id,d.id,d.owner_id)=(target,draft,public.app_user_id()))
    OR EXISTS (SELECT FROM public.finance_expense_claims c
      JOIN public.live_finance_approvers(target) a ON a.id=c.approver_id
      WHERE (c.workspace_id,c.draft_id,a.id)=(target,draft,public.app_user_id()))
  )
$$;
REVOKE ALL ON FUNCTION can_read_expense_lines(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_read_expense_lines(uuid,uuid) TO dashboard_runtime;
CREATE POLICY read_expense_lines ON expense_lines FOR SELECT TO dashboard_runtime
  USING (can_read_expense_lines(workspace_id,expense_id));
CREATE POLICY add_expense_lines ON expense_lines FOR INSERT TO dashboard_runtime
  WITH CHECK (EXISTS (SELECT FROM expense_drafts d WHERE (d.workspace_id,d.id,d.owner_id)=
    (expense_lines.workspace_id,expense_id,app_user_id()) AND NOT d.finance_locked));
GRANT SELECT,INSERT ON expense_lines TO dashboard_runtime;
