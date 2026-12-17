CREATE FUNCTION require_workspace_operator(target uuid,session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.platform_workspace_operators g
    WHERE (g.workspace_id,g.operator_id)=(target,public.app_user_id()) AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
END $$;
CREATE FUNCTION require_holding_operator(target uuid,session_digest text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.platform_owner_can_manage(session_digest) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501';
  END IF;
  PERFORM 1 FROM public.platform_holding_operators g WHERE (g.holding_id,g.operator_id)=(target,public.app_user_id())
    AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501'; END IF;
  PERFORM 1 FROM public.holdings h WHERE h.id=target AND h.lifecycle='active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404'; END IF;
END $$;

CREATE TABLE holding_dashboard_templates (
  holding_id uuid NOT NULL REFERENCES holdings,
  revision integer NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  sections text[] NOT NULL CHECK(cardinality(sections) BETWEEN 1 AND 3 AND array_position(sections,NULL) IS NULL
    AND sections <@ ARRAY['workspaces','allocations','planned_time']::text[]),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(holding_id,revision)
);
ALTER TABLE holding_dashboard_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE holding_dashboard_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY read_holding_templates ON holding_dashboard_templates FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_holding_templates ON holding_dashboard_templates FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION read_holding_dashboard_template(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_holding_operator(target,session_digest);
  RETURN coalesce((
    SELECT jsonb_build_object('revision',t.revision,'sections',t.sections)
    FROM public.holding_dashboard_templates t WHERE t.holding_id=target ORDER BY t.revision DESC LIMIT 1
  ),'{"revision":0,"sections":["workspaces","allocations","planned_time"]}'::jsonb);
END $$;

CREATE FUNCTION save_holding_dashboard_template(target uuid,session_digest text,expected integer,sections text[]) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE template jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5322));
  template := public.read_holding_dashboard_template(target,session_digest);
  PERFORM public.check_scoped_role_revision(expected,(template->>'revision')::integer);
  IF cardinality(sections) <> (SELECT count(DISTINCT s) FROM unnest(sections) s) THEN
    RAISE EXCEPTION USING ERRCODE='PT400';
  END IF;
  INSERT INTO public.holding_dashboard_templates(holding_id,revision,actor_id,sections)
    VALUES(target,expected+1,public.app_user_id(),sections);
  RETURN jsonb_build_object('revision',expected+1,'sections',sections);
END $$;

CREATE TABLE workspace_custom_domains (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  hostname text UNIQUE CHECK(length(hostname)<=253 AND hostname ~ '^[a-z0-9][a-z0-9.-]*[a-z]$'),
  challenge text CHECK(challenge ~ '^[a-f0-9]{64}$'),
  verified_at timestamptz,
  revision integer NOT NULL CHECK(revision>0),
  CHECK ((hostname IS NULL)=(challenge IS NULL) AND (hostname IS NOT NULL OR verified_at IS NULL))
);
CREATE TABLE workspace_domain_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  hostname text,
  state text NOT NULL CHECK(state IN ('pending','verified','removed')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision)
);
ALTER TABLE workspace_custom_domains ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_custom_domains FORCE ROW LEVEL SECURITY;
CREATE POLICY govern_workspace_domains ON workspace_custom_domains TO CURRENT_USER USING(true);
ALTER TABLE workspace_domain_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_domain_events FORCE ROW LEVEL SECURITY;
CREATE POLICY append_domain_events ON workspace_domain_events FOR INSERT TO CURRENT_USER WITH CHECK(true);
CREATE POLICY published_domain_workspace ON workspaces FOR SELECT TO CURRENT_USER USING (
  active AND EXISTS(SELECT FROM public.workspace_custom_domains d WHERE d.workspace_id=workspaces.id AND d.verified_at IS NOT NULL)
);

CREATE FUNCTION read_workspace_domain(target uuid,session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM public.require_workspace_operator(target,session_digest);
  RETURN coalesce((SELECT to_jsonb(d)-'workspace_id' FROM public.workspace_custom_domains d WHERE d.workspace_id=target),
    '{"revision":0,"hostname":null,"challenge":null,"verified_at":null}'::jsonb);
END $$;

CREATE FUNCTION save_workspace_domain(target uuid,session_digest text,expected integer,next_host text,
  proof text,verify boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_domain public.workspace_custom_domains%ROWTYPE;
DECLARE result public.workspace_custom_domains%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_operator(target,session_digest);
  SELECT d.* INTO current_domain FROM public.workspace_custom_domains d WHERE d.workspace_id=target;
  PERFORM public.check_scoped_role_revision(expected,current_domain.revision);
  IF verify AND (next_host IS NULL OR next_host IS DISTINCT FROM current_domain.hostname
     OR proof IS NULL OR proof IS DISTINCT FROM current_domain.challenge) THEN
    RAISE EXCEPTION USING ERRCODE='PT409';
  END IF;
  IF NOT verify AND next_host IS NOT DISTINCT FROM current_domain.hostname THEN
    RETURN public.read_workspace_domain(target,session_digest);
  END IF;
  INSERT INTO public.workspace_custom_domains VALUES(target,next_host,proof,CASE WHEN verify THEN clock_timestamp() END,expected+1)
    ON CONFLICT(workspace_id) DO UPDATE SET hostname=excluded.hostname,challenge=excluded.challenge,
      verified_at=excluded.verified_at,revision=excluded.revision
    RETURNING * INTO result;
  INSERT INTO public.workspace_domain_events(workspace_id,revision,actor_id,hostname,state)
    VALUES(target,result.revision,public.app_user_id(),coalesce(result.hostname,current_domain.hostname),
     CASE WHEN verify THEN 'verified' WHEN next_host IS NULL THEN 'removed' ELSE 'pending' END);
  RETURN to_jsonb(result)-'workspace_id';
EXCEPTION WHEN unique_violation THEN
  RAISE EXCEPTION USING ERRCODE='PT409';
END $$;

CREATE FUNCTION resolve_workspace_domain(host text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT w.id FROM public.workspace_custom_domains d JOIN public.workspaces w ON w.id=d.workspace_id
  WHERE d.hostname=host AND d.verified_at IS NOT NULL AND w.active
$$;

REVOKE ALL ON FUNCTION require_workspace_operator(uuid,text),require_holding_operator(uuid,text),
  read_holding_dashboard_template(uuid,text),save_holding_dashboard_template(uuid,text,integer,text[]),
  read_workspace_domain(uuid,text),save_workspace_domain(uuid,text,integer,text,text,boolean),resolve_workspace_domain(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_holding_dashboard_template(uuid,text),save_holding_dashboard_template(uuid,text,integer,text[]),
  read_workspace_domain(uuid,text),save_workspace_domain(uuid,text,integer,text,text,boolean),resolve_workspace_domain(text) TO dashboard_runtime;
