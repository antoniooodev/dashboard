CREATE TABLE holdings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  lifecycle text NOT NULL CHECK (lifecycle IN ('draft','active','suspended','archived')),
  lifecycle_revision integer NOT NULL DEFAULT 1 CHECK (lifecycle_revision>0)
);
ALTER TABLE holdings ENABLE ROW LEVEL SECURITY;
ALTER TABLE holdings FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_holdings ON holdings TO CURRENT_USER USING(true);

CREATE TABLE platform_holding_provisioners (
  operator_id uuid PRIMARY KEY REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at))
);
CREATE TABLE platform_holding_operators (
  holding_id uuid NOT NULL REFERENCES holdings,
  operator_id uuid NOT NULL REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (holding_id,operator_id)
);
CREATE INDEX platform_holding_operators_by_actor ON platform_holding_operators(operator_id,holding_id);
CREATE TABLE holding_lifecycle_events (
  holding_id uuid NOT NULL REFERENCES holdings,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  previous_name text,
  previous_state text,
  name text NOT NULL,
  state text NOT NULL,
  request_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (holding_id,revision)
);
CREATE UNIQUE INDEX holding_lifecycle_creation_receipt ON holding_lifecycle_events(actor_id,request_id)
  WHERE request_id IS NOT NULL;

ALTER TABLE platform_holding_provisioners ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_holding_provisioners FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_holding_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_holding_operators FORCE ROW LEVEL SECURITY;
ALTER TABLE holding_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE holding_lifecycle_events FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_holding_creators ON platform_holding_provisioners TO CURRENT_USER USING(true);
CREATE POLICY provision_holding_operators ON platform_holding_operators TO CURRENT_USER USING(true);
CREATE POLICY read_holding_lifecycle_events ON holding_lifecycle_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_holding_lifecycle_events ON holding_lifecycle_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION has_platform_holding_grant(session_digest text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.active_session_user(session_digest,false) u WHERE u.id=public.app_user_id() AND (
      EXISTS (SELECT FROM public.platform_holding_provisioners p WHERE p.operator_id=u.id AND p.expires_at>statement_timestamp())
      OR EXISTS (SELECT FROM public.platform_holding_operators g WHERE g.operator_id=u.id AND g.expires_at>statement_timestamp())
    )
  )
$$;

CREATE FUNCTION list_platform_holdings(session_digest text, after_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        can_create boolean;
BEGIN
  SELECT EXISTS(SELECT FROM public.platform_holding_provisioners g
    WHERE g.operator_id=actor AND g.expires_at>statement_timestamp()) INTO can_create;
  IF NOT can_create AND NOT EXISTS(SELECT FROM public.platform_holding_operators g
    WHERE g.operator_id=actor AND g.expires_at>statement_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding lifecycle access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  RETURN jsonb_build_object('can_create',can_create,'items',coalesce((
    SELECT jsonb_agg(to_jsonb(item) ORDER BY item.id) FROM (
      SELECT w.id,w.name,w.lifecycle AS state,w.lifecycle_revision AS revision
      FROM public.platform_holding_operators g JOIN public.holdings w ON w.id=g.holding_id
      WHERE g.operator_id=actor AND g.expires_at>statement_timestamp()
        AND (after_id IS NULL OR w.id>after_id)
      ORDER BY w.id LIMIT 51
    ) item
  ),'[]'::jsonb));
END $$;

CREATE FUNCTION create_platform_holding(session_digest text, request_key uuid, next_name text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_row public.platform_holding_provisioners%ROWTYPE;
        holding_row public.holdings%ROWTYPE;
        receipt public.holding_lifecycle_events%ROWTYPE;
BEGIN
  IF request_key IS NULL OR next_name IS NULL OR length(btrim(next_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid holding name or request key';
  END IF;
  SELECT g.* INTO grant_row FROM public.platform_holding_provisioners g
    WHERE g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding creation denied'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(actor::text || request_key::text,4672));
  IF grant_row.expires_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding creation denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT e.* INTO receipt FROM public.holding_lifecycle_events e WHERE e.actor_id=actor AND e.request_id=request_key;
  IF FOUND THEN
    PERFORM 1 FROM public.platform_holding_operators g WHERE g.operator_id=actor
      AND g.holding_id=receipt.holding_id AND g.expires_at>clock_timestamp() FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding lifecycle access denied'; END IF;
    IF receipt.name<>btrim(next_name) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Holding creation key is already in use';
    END IF;
    SELECT w.* INTO holding_row FROM public.holdings w WHERE w.id=receipt.holding_id;
  ELSE
    INSERT INTO public.holdings(name,lifecycle) VALUES(btrim(next_name),'draft') RETURNING * INTO holding_row;
    INSERT INTO public.platform_holding_operators(holding_id,operator_id,issued_by,expires_at)
      VALUES(holding_row.id,actor,grant_row.issued_by,grant_row.expires_at);
    INSERT INTO public.holding_lifecycle_events(holding_id,revision,actor_id,name,state,request_id)
      VALUES(holding_row.id,holding_row.lifecycle_revision,actor,holding_row.name,holding_row.lifecycle,request_key);
  END IF;
  RETURN QUERY SELECT holding_row.id,holding_row.name,holding_row.lifecycle,holding_row.lifecycle_revision;
END $$;

CREATE FUNCTION change_platform_holding(target uuid, session_digest text, expected_revision integer, next_name text, next_state text)
RETURNS TABLE(id uuid,name text,state text,revision integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_expires timestamptz;
        previous public.holdings%ROWTYPE;
        changed public.holdings%ROWTYPE;
        matching boolean;
BEGIN
  IF expected_revision IS NULL OR expected_revision<1 OR next_name IS NULL OR length(btrim(next_name)) NOT BETWEEN 1 AND 120
    OR next_state IS NULL OR next_state NOT IN ('draft','active','suspended','archived') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid holding change';
  END IF;
  SELECT g.expires_at INTO grant_expires FROM public.platform_holding_operators g
    WHERE g.holding_id=target AND g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding lifecycle access denied'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  SELECT w.* INTO previous FROM public.holdings w WHERE w.id=target FOR UPDATE;
  IF grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding lifecycle access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  matching := ROW(previous.name,previous.lifecycle)=ROW(btrim(next_name),next_state);
  IF matching AND (previous.lifecycle_revision=expected_revision OR (
    previous.lifecycle_revision-expected_revision=1 AND EXISTS (
      SELECT FROM public.holding_lifecycle_events e WHERE e.holding_id=target
        AND e.revision=previous.lifecycle_revision AND e.actor_id=actor
    ))) THEN
    RETURN QUERY SELECT previous.id,previous.name,previous.lifecycle,previous.lifecycle_revision;
    RETURN;
  END IF;
  IF previous.lifecycle_revision<>expected_revision OR previous.lifecycle_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Holding revision changed';
  END IF;
  IF previous.lifecycle<>next_state AND NOT (
    next_state='active' OR (previous.lifecycle='active' AND next_state='suspended')
    OR (previous.lifecycle IN ('active','suspended') AND next_state='archived')
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Holding transition unavailable';
  END IF;
  UPDATE public.holdings w SET name=btrim(next_name),lifecycle=next_state,lifecycle_revision=previous.lifecycle_revision+1
    WHERE w.id=target RETURNING * INTO changed;
  INSERT INTO public.holding_lifecycle_events(holding_id,revision,actor_id,previous_name,previous_state,name,state)
    VALUES(target,changed.lifecycle_revision,actor,previous.name,previous.lifecycle,changed.name,changed.lifecycle);
  RETURN QUERY SELECT changed.id,changed.name,changed.lifecycle,changed.lifecycle_revision;
END $$;

REVOKE ALL ON FUNCTION has_platform_holding_grant(text),list_platform_holdings(text,uuid),
  create_platform_holding(text,uuid,text),change_platform_holding(uuid,text,integer,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_platform_holding_grant(text),list_platform_holdings(text,uuid),
  create_platform_holding(text,uuid,text),change_platform_holding(uuid,text,integer,text,text) TO dashboard_runtime;

CREATE TABLE workspace_holding_links (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces,
  holding_id uuid REFERENCES holdings,
  revision integer NOT NULL CHECK (revision>0)
);
CREATE INDEX workspace_holding_links_by_holding ON workspace_holding_links(holding_id) WHERE holding_id IS NOT NULL;
CREATE TABLE workspace_holding_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  actor_id uuid NOT NULL REFERENCES identities,
  previous_holding_id uuid REFERENCES holdings,
  holding_id uuid REFERENCES holdings,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision),
  CHECK (holding_id IS DISTINCT FROM previous_holding_id)
);
ALTER TABLE workspace_holding_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_holding_links FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_holding_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_holding_events FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_workspace_holding_links ON workspace_holding_links TO CURRENT_USER USING(true);
CREATE POLICY read_workspace_holding_events ON workspace_holding_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_workspace_holding_events ON workspace_holding_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION read_platform_workspace_holding(target uuid, session_digest text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        current_link public.workspace_holding_links%ROWTYPE;
        visible_holding jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM public.platform_workspace_operators g WHERE g.workspace_id=target
    AND g.operator_id=actor AND g.expires_at>clock_timestamp()) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  SELECT l.* INTO current_link FROM public.workspace_holding_links l WHERE l.workspace_id=target;
  SELECT jsonb_build_object('id',h.id,'name',h.name,'state',h.lifecycle) INTO visible_holding
    FROM public.holdings h JOIN public.platform_holding_operators g ON g.holding_id=h.id
    WHERE h.id=current_link.holding_id AND g.operator_id=actor AND g.expires_at>clock_timestamp();
  RETURN jsonb_build_object('linked',current_link.holding_id IS NOT NULL,'holding',visible_holding,
    'can_change',current_link.holding_id IS NULL OR visible_holding IS NOT NULL,'revision',coalesce(current_link.revision,0));
END $$;

CREATE FUNCTION change_platform_workspace_holding(target uuid, session_digest text, destination uuid, expected_revision integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
        grant_expires timestamptz;
        current_link public.workspace_holding_links%ROWTYPE;
        scoped integer;
        holding_state text;
        current_revision integer;
        next_revision integer;
BEGIN
  IF expected_revision IS NULL OR expected_revision<0 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid link revision';
  END IF;
  SELECT g.expires_at INTO grant_expires FROM public.platform_workspace_operators g
    WHERE g.workspace_id=target AND g.operator_id=actor AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Workspace lifecycle access denied'; END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  SELECT l.* INTO current_link FROM public.workspace_holding_links l WHERE l.workspace_id=target;

  -- Lock both scopes in stable order so a holding cannot be suspended during a move.
  SELECT count(*)::int,max(visible.lifecycle) FILTER (WHERE visible.id=destination)
    INTO scoped,holding_state FROM (
      SELECT h.id,h.lifecycle FROM public.holdings h JOIN public.platform_holding_operators g ON g.holding_id=h.id
      WHERE h.id=ANY(ARRAY[current_link.holding_id,destination]) AND g.operator_id=actor
        AND g.expires_at>clock_timestamp()
      ORDER BY h.id FOR SHARE OF h,g
    ) visible;
  IF scoped<>(SELECT count(DISTINCT id) FROM unnest(ARRAY[current_link.holding_id,destination]) id)
    OR grant_expires<=clock_timestamp() OR EXISTS (
      SELECT FROM public.platform_holding_operators g WHERE g.operator_id=actor
        AND g.holding_id=ANY(ARRAY[current_link.holding_id,destination]) AND g.expires_at<=clock_timestamp()
    ) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Holding link access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  current_revision := coalesce(current_link.revision,0);
  IF current_link.holding_id IS NOT DISTINCT FROM destination AND (
    current_revision=expected_revision OR (current_revision-expected_revision=1 AND EXISTS (
      SELECT FROM public.workspace_holding_events e WHERE e.workspace_id=target
        AND e.revision=current_revision AND e.actor_id=actor
    ))) THEN
    RETURN public.read_platform_workspace_holding(target,session_digest);
  END IF;
  IF current_revision<>expected_revision OR current_revision=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Workspace holding revision changed';
  END IF;
  IF destination IS NOT NULL AND holding_state IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION USING ERRCODE='PT422', MESSAGE='Destination holding is inactive';
  END IF;
  next_revision := current_revision+1;
  INSERT INTO public.workspace_holding_links(workspace_id,holding_id,revision) VALUES(target,destination,next_revision)
    ON CONFLICT(workspace_id) DO UPDATE SET holding_id=excluded.holding_id,revision=excluded.revision;
  INSERT INTO public.workspace_holding_events(workspace_id,revision,actor_id,previous_holding_id,holding_id)
    VALUES(target,next_revision,actor,current_link.holding_id,destination);
  RETURN public.read_platform_workspace_holding(target,session_digest);
END $$;

REVOKE ALL ON FUNCTION read_platform_workspace_holding(uuid,text),change_platform_workspace_holding(uuid,text,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION read_platform_workspace_holding(uuid,text),change_platform_workspace_holding(uuid,text,uuid,integer) TO dashboard_runtime;
