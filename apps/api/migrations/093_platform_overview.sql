CREATE FUNCTION read_platform_overview(session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public SET TimeZone='UTC' AS $$
BEGIN
  IF NOT coalesce(public.platform_owner_can_manage(session_digest),false) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform overview access denied';
  END IF;

  RETURN (
    WITH active_workspaces AS (
      SELECT id FROM public.workspaces WHERE lifecycle='active'
    ), storage_scope AS (
      SELECT p.workspace_id,p.quota_bytes FROM public.workspace_storage_policies p
      JOIN active_workspaces w ON w.id=p.workspace_id
      JOIN public.workspace_modules m ON m.workspace_id=w.id AND m.module='storage'
    ), latest_recovery AS (
      SELECT k.kind,r.outcome
      FROM active_workspaces w
      CROSS JOIN (VALUES ('backup_finished'),('restore_preflight')) k(kind)
      LEFT JOIN LATERAL (
        SELECT e.outcome FROM public.platform_recovery_events e
        WHERE e.workspace_id=w.id AND e.kind=k.kind
        ORDER BY e.occurred_at DESC,e.id DESC LIMIT 1
      ) r ON true
    )
    SELECT jsonb_build_object(
      'as_of',statement_timestamp(),
      'services',jsonb_build_object('core_api','reachable','database','reachable'),
      'workspaces',(SELECT jsonb_build_object(
        'draft',count(*) FILTER (WHERE lifecycle='draft')::text,
        'active',count(*) FILTER (WHERE lifecycle='active')::text,
        'suspended',count(*) FILTER (WHERE lifecycle='suspended')::text,
        'archived',count(*) FILTER (WHERE lifecycle='archived')::text
      ) FROM public.workspaces),
      'holdings',(SELECT jsonb_build_object(
        'draft',count(*) FILTER (WHERE lifecycle='draft')::text,
        'active',count(*) FILTER (WHERE lifecycle='active')::text,
        'suspended',count(*) FILTER (WHERE lifecycle='suspended')::text,
        'archived',count(*) FILTER (WHERE lifecycle='archived')::text
      ) FROM public.holdings),
      'accounts',(SELECT jsonb_build_object(
        'enabled',count(*) FILTER (WHERE enabled)::text,
        'disabled',count(*) FILTER (WHERE NOT enabled)::text
      ) FROM public.identities),
      'storage',jsonb_build_object(
        'workspace_count',(SELECT count(*)::text FROM storage_scope),
        'quota_bytes',(SELECT coalesce(sum(quota_bytes),0)::text FROM storage_scope),
        'charged_bytes',(SELECT coalesce(sum(d.delta_bytes),0)::text
          FROM public.storage_usage_days d JOIN storage_scope s USING (workspace_id))
      ),
      'security',jsonb_build_object(
        'invitation_mismatches_30d',(SELECT count(*)::text FROM public.workspace_invitation_security_events e
          WHERE e.occurred_at>statement_timestamp()-INTERVAL '30 days' AND e.occurred_at<=statement_timestamp())
      ),
      'recovery',jsonb_build_object(
        'backup',(SELECT jsonb_build_object(
          'passed',count(*) FILTER (WHERE outcome='passed')::text,
          'failed',count(*) FILTER (WHERE outcome='failed')::text,
          'unreported',count(*) FILTER (WHERE outcome IS NULL)::text
        ) FROM latest_recovery WHERE kind='backup_finished'),
        'restore_preflight',(SELECT jsonb_build_object(
          'passed',count(*) FILTER (WHERE outcome='passed')::text,
          'failed',count(*) FILTER (WHERE outcome='failed')::text,
          'unreported',count(*) FILTER (WHERE outcome IS NULL)::text
        ) FROM latest_recovery WHERE kind='restore_preflight')
      )
    )
  );
END $$;

REVOKE ALL ON FUNCTION read_platform_overview(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_platform_overview(text) TO dashboard_runtime;
