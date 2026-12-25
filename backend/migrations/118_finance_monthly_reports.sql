CREATE FUNCTION list_finance_report_workspaces(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.has_finance_report_grant(target,session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance report delegation unavailable';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(jsonb_build_object('id',w.id,'name',w.name) ORDER BY w.name,w.id)
    FROM public.finance_report_readers g JOIN public.workspaces w ON w.id=g.workspace_id
    WHERE g.user_id=public.app_user_id() AND g.expires_at>clock_timestamp()
      AND public.active_workspace_member(g.user_id,g.workspace_id) AND public.finance_enabled(g.workspace_id)),'[]');
END $$;

CREATE FUNCTION read_finance_monthly_report(target uuid,session_digest text,requested uuid[],start_day date,end_day date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.require_finance_claim_scope(target,session_digest);
        tenant uuid;
        expires timestamptz;
        earliest_expiry timestamptz;
        collected jsonb := '[]';
        batch jsonb;
BEGIN
  IF start_day IS NULL OR end_day IS NULL OR NOT isfinite(start_day) OR NOT isfinite(end_day)
     OR end_day<start_day OR end_day-start_day>=366 OR requested IS NULL OR cardinality(requested) NOT BETWEEN 1 AND 12
     OR array_position(requested,NULL) IS NOT NULL OR NOT target=ANY(requested) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid monthly Finance report scope';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  FOR tenant IN SELECT DISTINCT id FROM unnest(requested) AS r(id) ORDER BY id LOOP
    PERFORM set_config('app.workspace_id',tenant::text,true);
    PERFORM public.require_finance_claim_scope(tenant,session_digest);
    SELECT g.expires_at INTO expires FROM public.finance_report_readers g
      WHERE g.workspace_id=tenant AND g.user_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND OR expires<=clock_timestamp() THEN
      RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance report delegation unavailable';
    END IF;
    earliest_expiry := least(earliest_expiry,expires);

    SELECT coalesce(jsonb_agg(to_jsonb(monthly)),'[]') INTO batch FROM (
      SELECT to_char(c.spent_on,'YYYY-MM') AS month,c.currency,c.status,count(*) AS count,sum(c.amount) AS amount
      FROM public.finance_expense_claims c WHERE c.workspace_id=tenant AND c.spent_on BETWEEN start_day AND end_day
      GROUP BY 1,c.currency,c.status LIMIT 12001
    ) monthly;
    IF jsonb_array_length(batch)+jsonb_array_length(collected)>12000 THEN
      RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Monthly report range is too large';
    END IF;
    collected := collected || batch;
  END LOOP;

  PERFORM set_config('app.workspace_id',target::text,true);
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF earliest_expiry<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Finance report delegation unavailable';
  END IF;
  RETURN coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.month,t.currency,t.status) FROM (
    SELECT r.month,r.currency,r.status,sum(r.count)::text AS count,trim_scale(sum(r.amount))::text AS amount
    FROM jsonb_to_recordset(collected) AS r(month text,currency text,status text,count bigint,amount numeric)
    GROUP BY r.month,r.currency,r.status
  ) t),'[]');
END $$;

REVOKE ALL ON FUNCTION list_finance_report_workspaces(uuid,text),read_finance_monthly_report(uuid,text,uuid[],date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_finance_report_workspaces(uuid,text),read_finance_monthly_report(uuid,text,uuid[],date,date) TO dashboard_runtime;
