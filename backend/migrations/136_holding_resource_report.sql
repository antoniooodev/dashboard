CREATE FUNCTION read_holding_resource_report(target uuid,session_digest text,first_day date,last_day date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Holding resource report denied';
  END IF;
  PERFORM 1 FROM public.platform_holding_operators g
    WHERE g.holding_id=target AND g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Holding resource report denied';
  END IF;
  IF first_day IS NULL OR last_day IS NULL OR NOT isfinite(first_day) OR NOT isfinite(last_day)
    OR first_day>last_day OR last_day-first_day>365 THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid resource report period';
  END IF;
  PERFORM 1 FROM public.holdings h WHERE h.id=target AND h.lifecycle='active' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Active holding unavailable';
  END IF;
  RETURN (
    WITH project_workspaces AS (
      SELECT w.id FROM public.workspace_holding_links h
      JOIN public.workspaces w ON w.id=h.workspace_id AND w.lifecycle='active'
      WHERE h.holding_id=target AND EXISTS (
        SELECT FROM public.workspace_modules m WHERE m.workspace_id=w.id AND m.module='projects'
      )
    ), matching_allocations AS (
      SELECT a.minutes FROM public.project_resource_allocations a
      JOIN project_workspaces w ON w.id=a.workspace_id
      JOIN public.memberships m ON (m.workspace_id,m.user_id)=(a.workspace_id,a.user_id) AND m.active
      JOIN public.identities i ON i.id=a.user_id AND i.enabled
      WHERE a.starts_on<=last_day AND a.ends_on>=first_day
    )
    SELECT jsonb_build_object(
      'holding_id',target,'from',first_day,'through',last_day,'as_of',statement_timestamp(),
      'workspace_count',(SELECT count(*)::text FROM project_workspaces),
      'allocation_count',count(*)::text,
      'planned_minutes',coalesce(sum(minutes::numeric),0)::text
    ) FROM matching_allocations
  );
END $$;
REVOKE ALL ON FUNCTION read_holding_resource_report(uuid,text,date,date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_holding_resource_report(uuid,text,date,date) TO dashboard_runtime;
