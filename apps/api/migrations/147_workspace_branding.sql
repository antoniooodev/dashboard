CREATE TABLE workspace_branding_revisions (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  palette text CHECK (palette IN ('iris','blue','teal')),
  monogram text CHECK (monogram COLLATE "C" ~ '^[A-Z0-9]{1,3}$'),
  actor_id uuid NOT NULL REFERENCES identities,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision)
);
ALTER TABLE workspace_branding_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_branding_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY read_workspace_branding ON workspace_branding_revisions
  FOR SELECT TO CURRENT_USER USING (true);
CREATE POLICY append_workspace_branding ON workspace_branding_revisions
  FOR INSERT TO CURRENT_USER WITH CHECK (true);

CREATE FUNCTION workspace_branding(target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('palette',b.palette,'monogram',b.monogram)
  FROM public.workspace_branding_revisions b
  WHERE b.workspace_id=target AND public.permitted_workspace(target)
  ORDER BY b.revision DESC LIMIT 1
$$;

CREATE FUNCTION manage_workspace_branding(target uuid,session_digest text,expected integer,next_palette text,next_monogram text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        latest public.workspace_branding_revisions%ROWTYPE;
        current_revision integer;
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace branding access denied';
  END IF;
  PERFORM 1 FROM public.platform_workspace_operators o
    WHERE (o.workspace_id,o.operator_id)=(target,actor) AND o.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Workspace branding access denied'; END IF;
  IF expected<0 OR next_palette NOT IN ('iris','blue','teal')
    OR next_monogram COLLATE "C" !~ '^[A-Z0-9]{1,3}$'
    OR (expected IS NULL AND (next_palette IS NOT NULL OR next_monogram IS NOT NULL))
  THEN RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid workspace branding'; END IF;
  IF expected IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(target::text,8046));
  END IF;
  SELECT b.* INTO latest FROM public.workspace_branding_revisions b
    WHERE b.workspace_id=target ORDER BY b.revision DESC LIMIT 1;
  current_revision := coalesce(latest.revision,0);
  IF expected IS NOT NULL THEN
    IF expected<>current_revision AND NOT (
      expected=current_revision-1 AND latest.actor_id IS NOT DISTINCT FROM actor
      AND latest.palette IS NOT DISTINCT FROM next_palette AND latest.monogram IS NOT DISTINCT FROM next_monogram
    ) THEN RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Workspace branding changed'; END IF;
    IF latest.palette IS DISTINCT FROM next_palette OR latest.monogram IS DISTINCT FROM next_monogram THEN
      IF current_revision=2147483647 THEN
        RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Workspace branding revision exhausted';
      END IF;
      current_revision := current_revision+1;
      INSERT INTO public.workspace_branding_revisions(workspace_id,revision,palette,monogram,actor_id)
        VALUES(target,current_revision,next_palette,next_monogram,actor);
      latest.palette := next_palette;
      latest.monogram := next_monogram;
    END IF;
  END IF;
  RETURN jsonb_build_object('palette',latest.palette,'monogram',latest.monogram,'revision',current_revision);
END $$;

REVOKE ALL ON FUNCTION workspace_branding(uuid),manage_workspace_branding(uuid,text,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION workspace_branding(uuid),manage_workspace_branding(uuid,text,integer,text,text)
  TO dashboard_runtime;
