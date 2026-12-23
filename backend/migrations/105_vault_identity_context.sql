CREATE FUNCTION vault_identity_context(provider text, principal text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT coalesce((
    SELECT CASE
      WHEN NOT i.enabled THEN 'disabled'
      WHEN EXISTS (
        SELECT FROM public.memberships m
        JOIN public.workspaces w ON w.id=m.workspace_id AND w.active
        WHERE m.user_id=i.id AND m.active
      ) THEN 'active-member'
      ELSE 'no-active-membership'
    END
    FROM public.identities i WHERE i.issuer=provider AND i.subject=principal
  ),'unknown')
$$;
REVOKE ALL ON FUNCTION vault_identity_context(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION vault_identity_context(text,text) TO dashboard_runtime;
