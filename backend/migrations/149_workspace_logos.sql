CREATE TABLE workspace_logo_assets (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  content bytea CHECK (octet_length(content) BETWEEN 1 AND 65536)
);
CREATE TABLE workspace_logo_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  has_logo boolean NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision)
);
ALTER TABLE workspace_logo_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_logo_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_logo_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_logo_events FORCE ROW LEVEL SECURITY;
CREATE POLICY control_workspace_logo ON workspace_logo_assets TO CURRENT_USER USING (true);
CREATE POLICY read_workspace_logo_audit ON workspace_logo_events FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_workspace_logo_audit ON workspace_logo_events FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE OR REPLACE FUNCTION workspace_branding(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT CASE WHEN b.revision IS NOT NULL OR l.content IS NOT NULL THEN
    jsonb_build_object('palette',b.palette,'monogram',b.monogram)
    || CASE WHEN l.content IS NOT NULL THEN jsonb_build_object('logo_revision',l.revision) ELSE '{}'::jsonb END
  END
  FROM (SELECT target AS id) scope
  LEFT JOIN LATERAL (
    SELECT e.revision,e.palette,e.monogram FROM public.workspace_branding_revisions e
    WHERE e.workspace_id=scope.id ORDER BY e.revision DESC LIMIT 1
  ) b ON true
  LEFT JOIN public.workspace_logo_assets l ON l.workspace_id=scope.id
  WHERE public.permitted_workspace(scope.id)
$$;

CREATE FUNCTION workspace_logo(target uuid) RETURNS bytea
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT l.content FROM public.workspace_logo_assets l
  WHERE l.workspace_id=target AND public.permitted_workspace(target)
$$;

CREATE FUNCTION manage_workspace_logo(target uuid,session_digest text,expected integer,next_content bytea)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        latest public.workspace_logo_assets%ROWTYPE;
        prior_revision integer;
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace logo access denied';
  END IF;
  PERFORM 1 FROM public.platform_workspace_operators o
    WHERE (o.workspace_id,o.operator_id)=(target,actor) AND o.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace logo access denied'; END IF;
  IF expected<0 OR expected=2147483647 OR octet_length(next_content) NOT BETWEEN 1 AND 65536
    OR (expected IS NULL AND next_content IS NOT NULL)
  THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid workspace logo'; END IF;
  IF expected IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended(target::text,8047)); END IF;
  SELECT l.* INTO latest FROM public.workspace_logo_assets l WHERE l.workspace_id=target;
  prior_revision := coalesce(latest.revision,0);
  IF expected IS NOT NULL THEN
    IF expected<>prior_revision AND NOT (
      expected=prior_revision-1 AND latest.content IS NOT DISTINCT FROM next_content AND EXISTS (
        SELECT FROM public.workspace_logo_events e WHERE (e.workspace_id,e.revision,e.actor_id)=(target,prior_revision,actor)
      )
    ) THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Workspace logo changed'; END IF;
    IF latest.content IS DISTINCT FROM next_content THEN
      prior_revision := prior_revision+1;
      INSERT INTO public.workspace_logo_assets(workspace_id,revision,content)
        VALUES(target,prior_revision,next_content)
        ON CONFLICT(workspace_id) DO UPDATE SET revision=excluded.revision,content=excluded.content;
      INSERT INTO public.workspace_logo_events(workspace_id,revision,actor_id,has_logo)
        VALUES(target,prior_revision,actor,next_content IS NOT NULL);
      latest.content := next_content;
    END IF;
  END IF;
  RETURN jsonb_build_object('revision',prior_revision,'has_logo',latest.content IS NOT NULL);
END $$;

REVOKE ALL ON FUNCTION workspace_logo(uuid),manage_workspace_logo(uuid,text,integer,bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_logo(uuid),manage_workspace_logo(uuid,text,integer,bytea) TO dashboard_runtime;
