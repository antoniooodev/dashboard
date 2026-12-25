CREATE TABLE workspace_service_credentials (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 100),
  scope text NOT NULL CHECK (scope='workspace:status'),
  token_digest text NOT NULL CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  workspace_revision integer NOT NULL,
  issued_by uuid NOT NULL REFERENCES identities,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_by uuid REFERENCES identities,
  revoked_at timestamptz,
  replaces uuid,
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,token_digest),
  FOREIGN KEY(workspace_id,replaces) REFERENCES workspace_service_credentials(workspace_id,id),
  CHECK (expires_at>issued_at AND expires_at<=issued_at+interval '1 day'),
  CHECK ((revoked_by IS NULL)=(revoked_at IS NULL))
);
ALTER TABLE workspace_service_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_service_credentials FORCE ROW LEVEL SECURITY;
CREATE POLICY control_workspace_service_credentials ON workspace_service_credentials TO CURRENT_USER USING (true);

CREATE FUNCTION require_workspace_service_operator(target uuid,session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Service credential administration denied';
  END IF;
  PERFORM 1 FROM public.platform_workspace_operators g WHERE g.workspace_id=target
    AND g.operator_id=public.app_user_id() AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Service credential scope denied'; END IF;
END $$;

CREATE FUNCTION read_workspace_service_credentials(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_service_operator(target,session_digest);
  RETURN coalesce((
    SELECT jsonb_agg(to_jsonb(item) ORDER BY item.expires_at DESC,item.id)
    FROM (
      SELECT c.id,c.label,c.scope,c.expires_at FROM public.workspace_service_credentials c
      JOIN public.workspaces w ON w.id=c.workspace_id AND w.lifecycle='active' AND w.lifecycle_revision=c.workspace_revision
      WHERE c.workspace_id=target AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
      ORDER BY c.expires_at DESC,c.id LIMIT 20
    ) item
  ),'[]'::jsonb);
END $$;

CREATE FUNCTION issue_workspace_service_credential(
  target uuid,session_digest text,credential uuid,next_label text,secret_hash text,duration integer,replaced uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        revision integer;
        saved public.workspace_service_credentials%ROWTYPE;
        created_at timestamptz;
BEGIN
  PERFORM public.require_workspace_service_operator(target,session_digest);
  IF duration IS NULL OR duration NOT BETWEEN 5 AND 1440 OR credential IS NULL OR credential=replaced
    OR next_label IS NULL OR char_length(btrim(next_label)) NOT BETWEEN 1 AND 100 OR next_label~'[[:cntrl:]]'
    OR secret_hash IS NULL OR secret_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid service credential';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  SELECT w.lifecycle_revision INTO revision FROM public.workspaces w WHERE w.id=target AND w.lifecycle='active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Active workspace unavailable'; END IF;
  SELECT c.* INTO saved FROM public.workspace_service_credentials c WHERE (c.workspace_id,c.id)=(target,credential);
  IF FOUND THEN
    IF (saved.issued_by,saved.label,saved.expires_at-saved.issued_at,saved.replaces) IS DISTINCT FROM
      (actor,btrim(next_label),make_interval(mins=>duration),replaced) THEN
      RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Service credential request conflicts';
    END IF;
    RETURN jsonb_build_object('id',saved.id,'label',saved.label,'scope',saved.scope,
      'expires_at',saved.expires_at,'issued',false);
  END IF;
  created_at := clock_timestamp();
  IF replaced IS NOT NULL THEN
    UPDATE public.workspace_service_credentials SET revoked_at=created_at,revoked_by=actor
      WHERE (workspace_id,id)=(target,replaced) AND revoked_at IS NULL AND expires_at>created_at
        AND workspace_revision=revision;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Service credential unavailable'; END IF;
  END IF;
  IF (SELECT count(*) FROM public.workspace_service_credentials c WHERE c.workspace_id=target
    AND c.revoked_at IS NULL AND c.expires_at>created_at AND c.workspace_revision=revision)>=20 THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Active service credential limit reached';
  END IF;
  INSERT INTO public.workspace_service_credentials(
    workspace_id,id,label,scope,token_digest,workspace_revision,issued_by,issued_at,expires_at,replaces
  ) VALUES (
    target,credential,btrim(next_label),'workspace:status',secret_hash,revision,actor,created_at,
    created_at+make_interval(mins=>duration),replaced
  ) RETURNING * INTO saved;
  RETURN jsonb_build_object('id',saved.id,'label',saved.label,'scope',saved.scope,
    'expires_at',saved.expires_at,'issued',true);
END $$;

CREATE FUNCTION revoke_workspace_service_credential(target uuid,session_digest text,credential uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_service_operator(target,session_digest);
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  UPDATE public.workspace_service_credentials c SET revoked_at=clock_timestamp(),revoked_by=public.app_user_id()
    WHERE (c.workspace_id,c.id)=(target,credential) AND c.revoked_at IS NULL;
END $$;

CREATE FUNCTION read_service_workspace_status(target uuid,secret_hash text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(target::text,5321));
  PERFORM 1 FROM public.workspace_service_credentials c JOIN public.workspaces w ON w.id=c.workspace_id
    WHERE c.workspace_id=target AND c.token_digest=secret_hash AND c.scope='workspace:status'
      AND c.revoked_at IS NULL AND c.expires_at>clock_timestamp()
      AND w.lifecycle='active' AND w.lifecycle_revision=c.workspace_revision FOR SHARE OF c,w;
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'workspace_id',target,'status','active',
    'enabled_modules',coalesce((SELECT jsonb_agg(m.module ORDER BY m.module) FROM public.workspace_modules m
      WHERE m.workspace_id=target),'[]'::jsonb)
  );
END $$;

REVOKE ALL ON FUNCTION require_workspace_service_operator(uuid,text),read_workspace_service_credentials(uuid,text),
  issue_workspace_service_credential(uuid,text,uuid,text,text,integer,uuid),revoke_workspace_service_credential(uuid,text,uuid),
  read_service_workspace_status(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_workspace_service_credentials(uuid,text),
  issue_workspace_service_credential(uuid,text,uuid,text,text,integer,uuid),revoke_workspace_service_credential(uuid,text,uuid),
  read_service_workspace_status(uuid,text) TO dashboard_runtime;
