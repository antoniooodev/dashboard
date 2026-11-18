-- A reactivated account must sign in again. Membership suspension is workspace-local.
CREATE FUNCTION revoke_disabled_identity_sessions() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.sessions WHERE user_id=NEW.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION revoke_disabled_identity_sessions() FROM PUBLIC;
CREATE TRIGGER identity_suspended AFTER UPDATE OF enabled ON identities
FOR EACH ROW WHEN (OLD.enabled AND NOT NEW.enabled)
EXECUTE FUNCTION revoke_disabled_identity_sessions();

-- Limit row-lock privileges to these reads. Runtime callers cannot reassign a membership or session.
CREATE FUNCTION active_session_user(token_digest text) RETURNS TABLE(id uuid,name text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT i.id,i.name FROM public.sessions s JOIN public.identities i ON i.id=s.user_id
 WHERE s.digest=token_digest AND s.expires_at>now() AND i.enabled FOR SHARE OF i,s
$$;
CREATE FUNCTION active_workspace_member(account uuid,workspace uuid) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT 1 FROM public.memberships m JOIN public.workspaces w ON w.id=m.workspace_id
 WHERE m.user_id=account AND w.id=workspace AND m.active AND w.active FOR SHARE OF m,w)
$$;
CREATE FUNCTION active_oidc_identity(provider text, principal text) RETURNS TABLE(id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT i.id FROM public.identities i WHERE i.issuer=provider AND i.subject=principal AND i.enabled FOR SHARE OF i
$$;
REVOKE ALL ON FUNCTION active_session_user(text), active_workspace_member(uuid,uuid), active_oidc_identity(text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION active_session_user(text), active_workspace_member(uuid,uuid), active_oidc_identity(text,text) TO dashboard_runtime;
REVOKE UPDATE (id) ON identities, workspaces FROM dashboard_runtime;
REVOKE UPDATE (user_id) ON memberships, sessions FROM dashboard_runtime;
