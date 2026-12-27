-- Calendars of other services, read again by themselves from their private address,
-- and the private address where those services read the calendar of a person.
CREATE TABLE calendar_feeds (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  id uuid NOT NULL,
  provider text NOT NULL CHECK (provider IN ('google','apple','microsoft','other')),
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 80),
  -- Encrypted by the application, because whoever knows it reads the calendar.
  address bytea NOT NULL CHECK (octet_length(address) BETWEEN 29 AND 4096),
  host text NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  access_epoch text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  checked_at timestamptz,
  synced_at timestamptz,
  failure text CHECK (failure IN ('address','content','network','refused')),
  etag text CHECK (length(etag)<=500),
  digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
  events jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(events)='array' AND jsonb_array_length(events)<=2000),
  PRIMARY KEY(workspace_id,user_id,id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE calendar_feeds ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_feeds FORCE ROW LEVEL SECURITY;
CREATE POLICY own_calendar_feeds ON calendar_feeds TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
CREATE POLICY control_calendar_feeds ON calendar_feeds TO CURRENT_USER USING (true);
GRANT SELECT,INSERT,UPDATE,DELETE ON calendar_feeds TO dashboard_runtime;

CREATE TABLE calendar_subscriptions (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  access_epoch text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  read_at timestamptz,
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE calendar_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY own_calendar_subscriptions ON calendar_subscriptions TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
CREATE POLICY control_calendar_subscriptions ON calendar_subscriptions TO CURRENT_USER USING (true);
GRANT SELECT,INSERT,UPDATE,DELETE ON calendar_subscriptions TO dashboard_runtime;

-- Recognises the address and reads as its owner, with the access that they have now.
CREATE FUNCTION open_calendar_subscription(secret_hash text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE subscribed public.calendar_subscriptions%ROWTYPE;
BEGIN
  SELECT * INTO subscribed FROM public.calendar_subscriptions s WHERE s.token_digest=secret_hash;
  IF NOT FOUND THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock_shared(hashtextextended(subscribed.workspace_id::text,5321));
  PERFORM set_config('app.user_id',subscribed.user_id::text,true),set_config('app.workspace_id',subscribed.workspace_id::text,true);
  IF public.active_workspace_member(subscribed.user_id,subscribed.workspace_id) IS NOT TRUE
    OR public.calendar_provider_epoch(subscribed.workspace_id) IS DISTINCT FROM subscribed.access_epoch THEN
    PERFORM set_config('app.user_id','',true),set_config('app.workspace_id','',true);
    RETURN NULL;
  END IF;
  UPDATE public.calendar_subscriptions s SET read_at=clock_timestamp()
    WHERE s.token_digest=secret_hash AND (s.read_at IS NULL OR s.read_at<clock_timestamp()-interval '1 minute');
  RETURN subscribed.workspace_id;
END $$;
REVOKE ALL ON FUNCTION open_calendar_subscription(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION open_calendar_subscription(text) TO dashboard_runtime;
