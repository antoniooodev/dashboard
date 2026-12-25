CREATE TABLE finance_report_readers (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships
);

ALTER TABLE finance_report_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_report_readers FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_finance_report_readers ON finance_report_readers TO CURRENT_USER USING(true);

CREATE INDEX finance_expense_claims_spent_on ON finance_expense_claims(workspace_id,spent_on);

CREATE FUNCTION has_finance_report_grant(target uuid,session_digest text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
BEGIN
  RETURN EXISTS (
    SELECT FROM public.finance_report_readers g
    WHERE g.workspace_id=target AND g.user_id=actor AND g.expires_at>clock_timestamp()
  );
END $$;

CREATE FUNCTION read_finance_report(
  target uuid,session_digest text,start_day date,end_day date,after_currency text,after_status text
) RETURNS TABLE(currency text,status text,count text,amount text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        grant_expires timestamptz;
BEGIN
  SELECT g.expires_at INTO grant_expires FROM public.finance_report_readers g
  WHERE g.workspace_id=target AND g.user_id=actor AND g.expires_at>clock_timestamp()
  FOR SHARE;
  IF grant_expires IS NULL OR grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance report delegation unavailable';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  IF isfinite(start_day) IS FALSE OR isfinite(end_day) IS FALSE OR end_day<start_day
    OR (after_currency IS NULL)<>(after_status IS NULL)
    OR after_currency !~ '^[A-Z]{3}$'
    OR after_status NOT IN ('submitted','approved','rejected','cancelled','reimbursed') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid finance report filters';
  END IF;

  RETURN QUERY SELECT c.currency COLLATE "C",c.status COLLATE "C",
    count(*)::text,trim_scale(sum(c.amount))::text
  FROM public.finance_expense_claims c
  WHERE c.workspace_id=target AND (start_day IS NULL OR c.spent_on>=start_day)
    AND (end_day IS NULL OR c.spent_on<=end_day)
    AND (after_currency IS NULL OR (c.currency COLLATE "C",c.status COLLATE "C")>(after_currency,after_status))
  GROUP BY c.currency COLLATE "C",c.status COLLATE "C"
  ORDER BY c.currency COLLATE "C",c.status COLLATE "C"
  LIMIT 51;

  IF grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance report delegation unavailable';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
END $$;

REVOKE ALL ON FUNCTION has_finance_report_grant(uuid,text),read_finance_report(uuid,text,date,date,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_finance_report_grant(uuid,text),read_finance_report(uuid,text,date,date,text,text) TO dashboard_runtime;
