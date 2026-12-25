ALTER TABLE workspace_storage_policies
  ADD COLUMN quota_warning_percent smallint NOT NULL DEFAULT 80
  CHECK (quota_warning_percent BETWEEN 1 AND 99);

CREATE TABLE storage_quota_levels (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  level smallint NOT NULL CHECK (level BETWEEN 0 AND 2)
);

CREATE TABLE storage_quota_notices (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL,
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('storage_warning','storage_full')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  PRIMARY KEY (workspace_id,id,user_id),
  FOREIGN KEY (workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
CREATE INDEX storage_quota_notices_recipient ON storage_quota_notices(workspace_id,user_id,occurred_at DESC,id);

ALTER TABLE storage_quota_levels ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_quota_levels FORCE ROW LEVEL SECURITY;
CREATE POLICY maintain_storage_quota_levels ON storage_quota_levels TO CURRENT_USER USING (true);
ALTER TABLE storage_quota_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_quota_notices FORCE ROW LEVEL SECURITY;
CREATE POLICY maintain_storage_quota_notices ON storage_quota_notices TO CURRENT_USER USING (true);

CREATE FUNCTION storage_charged_bytes(target uuid) RETURNS bigint
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(sum(a.size_bytes),0) FROM public.note_attachments a WHERE a.workspace_id=target
$$;

CREATE OR REPLACE FUNCTION attachment_bytes_used(target uuid) RETURNS bigint
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN public.permitted_workspace(target) THEN public.storage_charged_bytes(target) ELSE 0 END
$$;

CREATE FUNCTION storage_worker_has_scope(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.storage_retention_delegations d
    JOIN public.workspaces w ON w.id=d.workspace_id AND w.active
    JOIN public.workspace_modules m ON m.workspace_id=w.id AND m.module='storage'
    JOIN pg_roles r ON r.rolname=d.login_name
    WHERE d.workspace_id=target AND d.login_name=session_user
      AND NOT r.rolsuper AND NOT r.rolbypassrls
      AND NOT pg_has_role(r.oid,'dashboard_runtime','MEMBER')
  )
$$;

CREATE FUNCTION next_storage_maintenance_workspace(previous uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT d.workspace_id FROM public.storage_retention_delegations d
  WHERE d.login_name=session_user AND (previous IS NULL OR d.workspace_id>previous)
    AND public.storage_worker_has_scope(d.workspace_id)
  ORDER BY d.workspace_id LIMIT 1
$$;

CREATE FUNCTION check_storage_quota_level(target uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  policy public.workspace_storage_policies%ROWTYPE;
  charged bigint;
  old_level smallint;
  next_level smallint;
  notice_id uuid;
  inserted integer;
BEGIN
  IF public.storage_worker_has_scope(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Storage maintenance denied';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,6842));
  IF public.storage_worker_has_scope(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Storage maintenance denied';
  END IF;
  SELECT * INTO policy FROM public.workspace_storage_policies WHERE workspace_id=target;
  IF NOT FOUND THEN RETURN 0; END IF;
  charged := public.storage_charged_bytes(target);
  next_level := CASE WHEN charged>=policy.quota_bytes THEN 2
    WHEN charged::numeric*100>=policy.quota_bytes::numeric*policy.quota_warning_percent THEN 1 ELSE 0 END;
  SELECT level INTO old_level FROM public.storage_quota_levels WHERE workspace_id=target;
  IF coalesce(old_level,0)=next_level THEN RETURN 0; END IF;
  INSERT INTO public.storage_quota_levels(workspace_id,level) VALUES(target,next_level)
    ON CONFLICT (workspace_id) DO UPDATE SET level=excluded.level;
  IF next_level<=coalesce(old_level,0) THEN RETURN 0; END IF;
  notice_id := gen_random_uuid();
  INSERT INTO public.storage_quota_notices(workspace_id,id,user_id,kind)
    SELECT target,notice_id,d.user_id,CASE WHEN next_level=2 THEN 'storage_full' ELSE 'storage_warning' END
    FROM public.workspace_storage_quota_delegations d
    JOIN public.memberships m ON m.workspace_id=d.workspace_id AND m.user_id=d.user_id AND m.active
    JOIN public.identities i ON i.id=d.user_id AND i.enabled
    WHERE d.workspace_id=target AND (d.expires_at IS NULL OR d.expires_at>statement_timestamp());
  GET DIAGNOSTICS inserted=ROW_COUNT;
  RETURN inserted;
END $$;

CREATE FUNCTION visible_storage_quota_notices(target uuid)
RETURNS TABLE(id uuid,kind text,occurred_at timestamptz,is_read boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT n.id,n.kind,n.occurred_at,n.read_at IS NOT NULL FROM public.storage_quota_notices n
  WHERE n.workspace_id=target AND n.user_id=public.app_user_id()
    AND public.can_manage_storage_quota(target)
$$;

CREATE FUNCTION acknowledge_storage_quota_notice(target uuid,notice uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  UPDATE public.storage_quota_notices SET read_at=coalesce(read_at,statement_timestamp())
  WHERE workspace_id=target AND id=notice AND user_id=public.app_user_id()
    AND public.can_manage_storage_quota(target);
  RETURN FOUND;
END $$;

REVOKE ALL ON FUNCTION storage_charged_bytes(uuid),storage_worker_has_scope(uuid),next_storage_maintenance_workspace(uuid),
  check_storage_quota_level(uuid),visible_storage_quota_notices(uuid),
  acknowledge_storage_quota_notice(uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION visible_storage_quota_notices(uuid),
  acknowledge_storage_quota_notice(uuid,uuid) TO dashboard_runtime;
