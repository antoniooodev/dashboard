CREATE TABLE workspace_external_storage (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  generation uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
CREATE TABLE storage_external_links (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  folder_id uuid NOT NULL,
  file_id uuid NOT NULL,
  file_revision integer NOT NULL,
  file_generation uuid,
  folder_revision integer NOT NULL,
  storage_revision integer NOT NULL,
  workspace_revision integer NOT NULL,
  policy_generation uuid NOT NULL,
  issuer_id uuid NOT NULL REFERENCES identities,
  membership_revision integer NOT NULL,
  token_digest text NOT NULL CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,token_digest),
  CHECK (expires_at>issued_at AND expires_at<=issued_at+interval '1 hour')
);
CREATE INDEX storage_external_links_by_file ON storage_external_links(workspace_id,folder_id,file_id,expires_at);
ALTER TABLE workspace_external_storage ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_external_storage FORCE ROW LEVEL SECURITY;
ALTER TABLE storage_external_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage_external_links FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_external_storage ON workspace_external_storage TO CURRENT_USER USING (true);
CREATE POLICY control_storage_external_links ON storage_external_links TO CURRENT_USER USING (true);

ALTER TABLE note_attachments ADD COLUMN external_share_generation uuid;
CREATE FUNCTION invalidate_external_storage_link() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.folder_id IS NOT NULL AND OLD.trashed_at IS NULL AND NEW.trashed_at IS NOT NULL THEN
    NEW.external_share_generation := gen_random_uuid();
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER invalidate_external_storage_link BEFORE UPDATE OF trashed_at ON note_attachments
FOR EACH ROW EXECUTE FUNCTION invalidate_external_storage_link();

CREATE FUNCTION can_issue_storage_external_link(target uuid, folder uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target) AND public.storage_enabled(target)
    AND EXISTS (SELECT FROM public.workspace_external_storage p WHERE p.workspace_id=target)
    AND EXISTS (SELECT FROM public.storage_folders f WHERE f.workspace_id=target
      AND f.id=folder AND f.owner_id=public.app_user_id() AND f.scope IN ('workspace','project'))
$$;

CREATE FUNCTION issue_storage_external_link(
  target uuid, folder uuid, file uuid, link uuid, secret_hash text, session_digest text, duration integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        a public.note_attachments%ROWTYPE;
        saved public.storage_external_links%ROWTYPE;
        created_at timestamptz;
        generation uuid;
BEGIN
  IF public.can_issue_storage_external_link(target,folder) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='File sharing unavailable';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF duration IS NULL OR duration NOT BETWEEN 5 AND 60 OR link IS NULL
     OR secret_hash IS NULL OR secret_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid link';
  END IF;
  SELECT p.generation INTO generation FROM public.workspace_external_storage p
    WHERE p.workspace_id=target FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='File sharing unavailable'; END IF;
  SELECT r.* INTO a FROM public.note_attachments r
    WHERE (r.workspace_id,r.folder_id,r.id)=(target,folder,file) AND r.ready
      AND r.trashed_at IS NULL AND NOT r.purging FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='File unavailable'; END IF;
  created_at := clock_timestamp();
  IF NOT EXISTS (SELECT FROM public.storage_external_links l WHERE (l.workspace_id,l.id)=(target,link))
    AND (
      SELECT count(*) FROM public.storage_external_links l
      WHERE (l.workspace_id,l.folder_id,l.file_id)=(target,folder,file) AND l.revoked_at IS NULL
        AND l.expires_at>created_at AND l.file_revision=a.file_revision
        AND l.file_generation IS NOT DISTINCT FROM a.external_share_generation
    )>=30 THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Active file link limit reached';
  END IF;
  INSERT INTO public.storage_external_links(
    workspace_id,id,folder_id,file_id,file_revision,file_generation,folder_revision,storage_revision,
    workspace_revision,policy_generation,issuer_id,membership_revision,token_digest,issued_at,expires_at
  )
  SELECT target,link,folder,file,a.file_revision,a.external_share_generation,f.revision,
    coalesce((SELECT max(c.revision) FROM public.workspace_module_changes c
      WHERE c.workspace_id=target AND c.module='storage'),0),
    w.lifecycle_revision,generation,actor,m.status_revision,secret_hash,created_at,
    created_at+make_interval(mins=>duration)
  FROM public.storage_folders f JOIN public.workspaces w ON w.id=f.workspace_id
  JOIN public.memberships m ON m.workspace_id=w.id AND m.user_id=actor
  WHERE (f.workspace_id,f.id)=(target,folder) AND f.owner_id=actor AND f.scope IN ('workspace','project')
  ON CONFLICT(workspace_id,id) DO NOTHING RETURNING * INTO saved;
  IF saved.id IS NULL THEN
    SELECT l.* INTO saved FROM public.storage_external_links l WHERE (l.workspace_id,l.id)=(target,link);
    IF (saved.folder_id,saved.file_id,saved.issuer_id) IS DISTINCT FROM (folder,file,actor)
      OR saved.expires_at-saved.issued_at<>make_interval(mins=>duration) THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Link request already used';
    END IF;
  END IF;
  RETURN jsonb_build_object('id',saved.id,'expires_at',saved.expires_at,'issued',saved.token_digest=secret_hash);
END $$;

CREATE FUNCTION revoke_storage_external_link(target uuid, folder uuid, file uuid, link uuid, session_digest text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.permitted_workspace(target) IS NOT TRUE OR NOT EXISTS (
    SELECT FROM public.storage_folders f WHERE (f.workspace_id,f.id)=(target,folder)
      AND f.owner_id=public.app_user_id()
  ) THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='File unavailable'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  UPDATE public.storage_external_links l SET revoked_at=coalesce(l.revoked_at,clock_timestamp())
    WHERE (l.workspace_id,l.folder_id,l.file_id,l.id)=(target,folder,file,link);
  RETURN FOUND;
END $$;

CREATE FUNCTION resolve_storage_external_link(target uuid,secret_hash text)
RETURNS TABLE(folder_id uuid, object_id uuid, filename text, digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public
SET app.user_id='' SET app.workspace_id='' AS $$
DECLARE link public.storage_external_links%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  SELECT l.* INTO link FROM public.storage_external_links l
    WHERE l.workspace_id=target AND l.token_digest=secret_hash AND l.revoked_at IS NULL
      AND l.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM set_config('app.workspace_id',target::text,true),set_config('app.user_id',link.issuer_id::text,true);
  IF public.can_issue_storage_external_link(target,link.folder_id) IS NOT TRUE THEN RETURN; END IF;
  IF NOT EXISTS (
    SELECT FROM public.workspace_external_storage p WHERE p.workspace_id=target
      AND p.generation=link.policy_generation FOR SHARE
  ) THEN RETURN; END IF;
  RETURN QUERY SELECT a.folder_id,a.object_id,a.filename,a.digest FROM public.note_attachments a
    JOIN public.storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
    JOIN public.workspaces w ON w.id=f.workspace_id
    JOIN public.memberships m ON m.workspace_id=w.id AND m.user_id=link.issuer_id
    JOIN public.identities i ON i.id=m.user_id AND i.enabled
    WHERE (a.workspace_id,a.folder_id,a.id)=(target,link.folder_id,link.file_id)
      AND a.ready AND a.trashed_at IS NULL AND NOT a.purging
      AND a.file_revision=link.file_revision AND a.external_share_generation IS NOT DISTINCT FROM link.file_generation
      AND f.revision=link.folder_revision AND f.owner_id=link.issuer_id
      AND m.active AND m.status_revision=link.membership_revision AND w.lifecycle_revision=link.workspace_revision
      AND link.storage_revision=coalesce((SELECT max(c.revision) FROM public.workspace_module_changes c
        WHERE c.workspace_id=target AND c.module='storage'),0)
      AND link.expires_at>clock_timestamp()
    FOR SHARE OF a,f,m,w,i;
END $$;

CREATE FUNCTION list_storage_external_links(target uuid,folder uuid,file uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.can_issue_storage_external_link(target,folder) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='File sharing unavailable';
  END IF;
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(result) ORDER BY result.expires_at DESC,result.id)
    FROM (
      SELECT l.id,l.expires_at FROM public.storage_external_links l
      JOIN public.note_attachments a ON (a.workspace_id,a.folder_id,a.id)=(l.workspace_id,l.folder_id,l.file_id)
      JOIN public.storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
      JOIN public.workspace_external_storage p ON p.workspace_id=l.workspace_id
      JOIN public.workspaces w ON w.id=l.workspace_id
      JOIN public.memberships m ON m.workspace_id=w.id AND m.user_id=l.issuer_id
      WHERE (l.workspace_id,l.folder_id,l.file_id)=(target,folder,file)
        AND l.revoked_at IS NULL AND l.expires_at>clock_timestamp()
        AND a.ready AND a.trashed_at IS NULL AND NOT a.purging
        AND a.file_revision=l.file_revision AND a.external_share_generation IS NOT DISTINCT FROM l.file_generation
        AND f.revision=l.folder_revision AND f.owner_id=l.issuer_id AND p.generation=l.policy_generation
        AND m.active AND m.status_revision=l.membership_revision AND w.lifecycle_revision=l.workspace_revision
        AND l.storage_revision=coalesce((SELECT max(c.revision) FROM public.workspace_module_changes c
          WHERE c.workspace_id=target AND c.module='storage'),0)
      ORDER BY l.expires_at DESC,l.id LIMIT 30
    ) result
  ),'[]'::jsonb);
END $$;

REVOKE ALL ON FUNCTION can_issue_storage_external_link(uuid,uuid),invalidate_external_storage_link(),
  issue_storage_external_link(uuid,uuid,uuid,uuid,text,text,integer),revoke_storage_external_link(uuid,uuid,uuid,uuid,text),
  resolve_storage_external_link(uuid,text),list_storage_external_links(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_issue_storage_external_link(uuid,uuid),
  issue_storage_external_link(uuid,uuid,uuid,uuid,text,text,integer),revoke_storage_external_link(uuid,uuid,uuid,uuid,text),
  resolve_storage_external_link(uuid,text),list_storage_external_links(uuid,uuid,uuid) TO dashboard_runtime;
