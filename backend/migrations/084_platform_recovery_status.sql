DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname='dashboard_recovery_reporter') THEN
    CREATE ROLE dashboard_recovery_reporter NOLOGIN;
  END IF;
END $$;

CREATE TABLE platform_recovery_readers (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  reader_id uuid NOT NULL REFERENCES identities,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,reader_id)
);
CREATE INDEX platform_recovery_readers_by_actor ON platform_recovery_readers(reader_id,workspace_id);

CREATE TABLE platform_recovery_reporters (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  reporter_role name NOT NULL,
  issued_by name NOT NULL DEFAULT session_user,
  expires_at timestamptz NOT NULL CHECK (isfinite(expires_at)),
  PRIMARY KEY (workspace_id,reporter_role)
);

CREATE TABLE platform_recovery_events (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL,
  reporter_role name NOT NULL,
  kind text NOT NULL CHECK (kind IN ('backup_finished','restore_preflight')),
  outcome text NOT NULL CHECK (outcome IN ('passed','failed')),
  occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
  backup_point_at timestamptz CHECK (isfinite(backup_point_at) AND backup_point_at<=occurred_at),
  objects_checked boolean,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind='restore_preflight')=(objects_checked IS NOT NULL)),
  CHECK (kind<>'backup_finished' OR outcome<>'passed' OR backup_point_at IS NOT NULL),
  PRIMARY KEY (workspace_id,id)
);
CREATE INDEX platform_recovery_events_latest ON platform_recovery_events(workspace_id,kind,occurred_at DESC,id DESC);
CREATE INDEX platform_recovery_events_last_success ON platform_recovery_events(workspace_id,occurred_at DESC,id DESC)
  WHERE kind='backup_finished' AND outcome='passed';

ALTER TABLE platform_recovery_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_recovery_readers FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_recovery_reporters ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_recovery_reporters FORCE ROW LEVEL SECURITY;
ALTER TABLE platform_recovery_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE platform_recovery_events FORCE ROW LEVEL SECURITY;
CREATE POLICY provision_platform_recovery_readers ON platform_recovery_readers TO CURRENT_USER USING(true);
CREATE POLICY provision_platform_recovery_reporters ON platform_recovery_reporters TO CURRENT_USER USING(true);
CREATE POLICY read_platform_recovery_events ON platform_recovery_events FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY append_platform_recovery_events ON platform_recovery_events FOR INSERT TO CURRENT_USER WITH CHECK(true);

CREATE FUNCTION has_platform_recovery_grant(session_digest text) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.active_session_user(session_digest,false) u JOIN public.platform_recovery_readers g ON g.reader_id=u.id
    WHERE u.id=public.app_user_id() AND g.expires_at>statement_timestamp()
  )
$$;

CREATE FUNCTION list_platform_recovery(session_digest text,after_id uuid)
RETURNS TABLE(id uuid,name text,backup jsonb,restore_preflight jsonb,last_successful_backup_point_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF NOT public.has_platform_recovery_grant(session_digest) THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform recovery access denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);

  RETURN QUERY
  WITH page AS (
    SELECT w.id,w.name
    FROM public.platform_recovery_readers g JOIN public.workspaces w ON w.id=g.workspace_id
    WHERE g.reader_id=actor AND g.expires_at>clock_timestamp()
      AND (after_id IS NULL OR w.id>after_id)
    ORDER BY w.id LIMIT 51
  )
  SELECT p.id,p.name,reports.entries->'backup_finished',reports.entries->'restore_preflight',
    (SELECT r.backup_point_at FROM public.platform_recovery_events r
     WHERE r.workspace_id=p.id AND r.kind='backup_finished' AND r.outcome='passed'
     ORDER BY r.occurred_at DESC,r.id DESC LIMIT 1)
  FROM page p
  LEFT JOIN LATERAL (
    SELECT jsonb_object_agg(k.kind,jsonb_build_object(
      'outcome',e.outcome,
      'occurred_at',to_char(e.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'backup_point_at',to_char(e.backup_point_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) || CASE WHEN k.kind='restore_preflight' THEN jsonb_build_object('objects_checked',e.objects_checked) ELSE '{}'::jsonb END) AS entries
    FROM (VALUES ('backup_finished'),('restore_preflight')) k(kind)
    CROSS JOIN LATERAL (
      SELECT r.outcome,r.occurred_at,r.backup_point_at,r.objects_checked
      FROM public.platform_recovery_events r WHERE r.workspace_id=p.id AND r.kind=k.kind
      ORDER BY r.occurred_at DESC,r.id DESC LIMIT 1
    ) e
  ) reports ON true
  ORDER BY p.id;
END $$;

CREATE FUNCTION record_platform_recovery_event(
  target uuid,event_key uuid,event_kind text,event_outcome text,event_time timestamptz,backup_time timestamptz,checked_objects boolean
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE grant_expires timestamptz;
        receipt public.platform_recovery_events%ROWTYPE;
BEGIN
  SELECT g.expires_at INTO grant_expires FROM public.platform_recovery_reporters g
    WHERE g.workspace_id=target AND g.reporter_role=session_user AND g.expires_at>clock_timestamp() FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform recovery reporting denied'; END IF;

  IF event_key IS NULL OR event_kind IS NULL OR event_kind NOT IN ('backup_finished','restore_preflight')
    OR event_outcome IS NULL OR event_outcome NOT IN ('passed','failed')
    OR event_time IS NULL OR NOT isfinite(event_time)
    OR event_time<TIMESTAMPTZ '0001-01-01 00:00+00' OR event_time>clock_timestamp()
    OR (backup_time IS NOT NULL AND (NOT isfinite(backup_time) OR backup_time<TIMESTAMPTZ '0001-01-01 00:00+00' OR backup_time>event_time))
    OR (event_kind='restore_preflight')<>(checked_objects IS NOT NULL)
    OR (event_kind='backup_finished' AND event_outcome='passed' AND backup_time IS NULL) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid platform recovery report';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || event_key::text,5941));
  IF grant_expires<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Platform recovery reporting denied';
  END IF;
  SELECT e.* INTO receipt FROM public.platform_recovery_events e WHERE e.workspace_id=target AND e.id=event_key;
  IF FOUND THEN
    IF ROW(receipt.reporter_role,receipt.kind,receipt.outcome,receipt.occurred_at,receipt.backup_point_at,receipt.objects_checked)
      IS DISTINCT FROM ROW(session_user,event_kind,event_outcome,event_time,backup_time,checked_objects) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Recovery report key is already in use';
    END IF;
  ELSE
    INSERT INTO public.platform_recovery_events(workspace_id,id,reporter_role,kind,outcome,occurred_at,backup_point_at,objects_checked)
      VALUES(target,event_key,session_user,event_kind,event_outcome,event_time,backup_time,checked_objects);
  END IF;
  RETURN event_key;
END $$;

REVOKE ALL ON FUNCTION has_platform_recovery_grant(text),list_platform_recovery(text,uuid),
  record_platform_recovery_event(uuid,uuid,text,text,timestamptz,timestamptz,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION has_platform_recovery_grant(text),list_platform_recovery(text,uuid) TO dashboard_runtime;
GRANT USAGE ON SCHEMA public TO dashboard_recovery_reporter;
GRANT EXECUTE ON FUNCTION record_platform_recovery_event(uuid,uuid,text,text,timestamptz,timestamptz,boolean) TO dashboard_recovery_reporter;
