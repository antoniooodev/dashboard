CREATE TABLE calendar_resources (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('room','equipment')),
  location text NOT NULL CHECK (char_length(location)<=200),
  active boolean NOT NULL DEFAULT true,
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  PRIMARY KEY (workspace_id,id)
);
CREATE UNIQUE INDEX calendar_resource_active_name
  ON calendar_resources(workspace_id,lower(name)) WHERE active;

CREATE TABLE calendar_resource_changes (
  workspace_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL,
  location text NOT NULL,
  active boolean NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,resource_id,revision),
  FOREIGN KEY (workspace_id,resource_id) REFERENCES calendar_resources,
  FOREIGN KEY (workspace_id,actor_id) REFERENCES memberships
);

CREATE TABLE calendar_resource_bookings (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL,
  member_id uuid NOT NULL,
  request_id uuid NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cancelled_at timestamptz,
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,member_id,request_id),
  FOREIGN KEY (workspace_id,resource_id) REFERENCES calendar_resources,
  FOREIGN KEY (workspace_id,member_id) REFERENCES memberships,
  CHECK (ends_at>starts_at)
);
CREATE INDEX calendar_resource_booking_slots
  ON calendar_resource_bookings(workspace_id,resource_id,starts_at) WHERE cancelled_at IS NULL;
CREATE INDEX calendar_resource_member_bookings
  ON calendar_resource_bookings(workspace_id,member_id,ends_at) WHERE cancelled_at IS NULL;

ALTER TABLE calendar_resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_resources FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_resource_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_resource_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE calendar_resource_bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_resource_bookings FORCE ROW LEVEL SECURITY;
CREATE POLICY calendar_resources_commands ON calendar_resources TO CURRENT_USER USING (true);
CREATE POLICY calendar_resource_changes_commands ON calendar_resource_changes TO CURRENT_USER USING (true);
CREATE POLICY calendar_resource_bookings_commands ON calendar_resource_bookings TO CURRENT_USER USING (true);

CREATE FUNCTION calendar_resource_context(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target)
    AND public.active_workspace_member(public.app_user_id(),target)
    AND public.workspace_module_enabled(target,'calendar')
$$;

CREATE FUNCTION can_manage_calendar_resources(target uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT public.calendar_resource_context(target) AND EXISTS (
    SELECT FROM public.workspace_module_delegations d
    WHERE d.workspace_id=target AND d.user_id=public.app_user_id()
      AND d.module='calendar' AND (d.expires_at IS NULL OR d.expires_at>now())
  )
$$;

CREATE FUNCTION read_calendar_resources(target uuid)
RETURNS TABLE(id uuid,name text,kind text,location text,active boolean,revision integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.calendar_resource_context(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar resource access denied';
  END IF;
  RETURN QUERY SELECT r.id,r.name,r.kind,r.location,r.active,r.revision
    FROM public.calendar_resources r
    WHERE r.workspace_id=target AND (r.active OR public.can_manage_calendar_resources(target))
    ORDER BY r.active DESC,lower(r.name),r.id;
END $$;

CREATE FUNCTION save_calendar_resource(target uuid, resource uuid, expected integer,
  next_name text,next_kind text,next_location text,next_active boolean,session_digest text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE saved public.calendar_resources%ROWTYPE;
BEGIN
  IF public.can_manage_calendar_resources(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar resource management denied';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  IF resource IS NULL THEN
    INSERT INTO public.calendar_resources(workspace_id,name,kind,location)
      VALUES(target,next_name,next_kind,next_location) RETURNING * INTO saved;
  ELSE
    SELECT * INTO saved FROM public.calendar_resources r
      WHERE r.workspace_id=target AND r.id=resource FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Calendar resource unavailable';
    END IF;
    IF (saved.name,saved.kind,saved.location,saved.active)
        IS NOT DISTINCT FROM (next_name,next_kind,next_location,next_active) THEN
      RETURN saved.id;
    END IF;
    IF expected IS DISTINCT FROM saved.revision THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Calendar resource changed';
    END IF;
    IF NOT next_active AND EXISTS (
      SELECT FROM public.calendar_resource_bookings b
      WHERE b.workspace_id=target AND b.resource_id=resource AND b.cancelled_at IS NULL
        AND b.ends_at>clock_timestamp()
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Calendar resource has current or future bookings';
    END IF;
    UPDATE public.calendar_resources r SET name=next_name,kind=next_kind,location=next_location,
      active=next_active,revision=r.revision+1
      WHERE r.workspace_id=target AND r.id=resource RETURNING * INTO saved;
  END IF;
  INSERT INTO public.calendar_resource_changes(workspace_id,resource_id,revision,actor_id,name,kind,location,active)
    VALUES(target,saved.id,saved.revision,public.app_user_id(),saved.name,saved.kind,saved.location,saved.active);
  RETURN saved.id;
END $$;

CREATE FUNCTION read_calendar_resource_bookings(target uuid,resource uuid,first_day date,last_day date)
RETURNS TABLE(id uuid,starts_at timestamptz,ends_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.calendar_resource_context(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar resource access denied';
  END IF;
  IF first_day IS NULL OR last_day IS NULL OR last_day-first_day NOT BETWEEN 0 AND 41 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid Calendar resource interval';
  END IF;
  IF NOT EXISTS (SELECT FROM public.calendar_resources r WHERE r.workspace_id=target AND r.id=resource
    AND (r.active OR public.can_manage_calendar_resources(target))) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Calendar resource unavailable';
  END IF;
  RETURN QUERY SELECT CASE WHEN b.member_id=public.app_user_id() THEN b.id ELSE NULL END,
      b.starts_at,b.ends_at
    FROM public.calendar_resource_bookings b
    WHERE b.workspace_id=target AND b.resource_id=resource AND b.cancelled_at IS NULL
      AND b.starts_at<(last_day+1)::timestamptz AND b.ends_at>first_day::timestamptz
    ORDER BY b.starts_at,b.ends_at,b.id;
END $$;

CREATE FUNCTION book_calendar_resource(target uuid,resource uuid,request_key uuid,
  first_instant timestamptz,last_instant timestamptz) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); enabled boolean; existing public.calendar_resource_bookings%ROWTYPE;
BEGIN
  IF public.calendar_resource_context(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar resource access denied';
  END IF;
  IF request_key IS NULL OR first_instant IS NULL OR last_instant IS NULL OR last_instant<=first_instant THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid Calendar resource booking';
  END IF;
  -- The member receipt and resource locks cover retries across rooms and concurrent edits.
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text || actor::text || request_key::text, 7012));
  SELECT * INTO existing FROM public.calendar_resource_bookings b
    WHERE b.workspace_id=target AND b.member_id=actor AND b.request_id=request_key;
  IF FOUND THEN
    IF (existing.resource_id,existing.starts_at,existing.ends_at)=(resource,first_instant,last_instant) THEN
      RETURN existing.id;
    END IF;
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Calendar resource booking request changed';
  END IF;
  SELECT r.active INTO enabled FROM public.calendar_resources r
    WHERE r.workspace_id=target AND r.id=resource FOR UPDATE;
  IF enabled IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Calendar resource unavailable';
  END IF;
  IF first_instant<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Calendar resource booking must start in the future';
  END IF;
  IF EXISTS (
    SELECT FROM public.calendar_resource_bookings b
    WHERE b.workspace_id=target AND b.resource_id=resource AND b.cancelled_at IS NULL
      AND b.starts_at<last_instant AND b.ends_at>first_instant
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Calendar resource already booked';
  END IF;
  INSERT INTO public.calendar_resource_bookings(workspace_id,resource_id,member_id,request_id,starts_at,ends_at)
    VALUES(target,resource,actor,request_key,first_instant,last_instant) RETURNING * INTO existing;
  RETURN existing.id;
END $$;

CREATE FUNCTION cancel_calendar_resource_booking(target uuid,resource uuid,booking uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_booking public.calendar_resource_bookings%ROWTYPE;
BEGIN
  IF public.calendar_resource_context(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar resource access denied';
  END IF;
  PERFORM 1 FROM public.calendar_resources r WHERE r.workspace_id=target AND r.id=resource FOR UPDATE;
  SELECT * INTO current_booking FROM public.calendar_resource_bookings b
    WHERE b.workspace_id=target AND b.resource_id=resource AND b.id=booking AND b.member_id=public.app_user_id();
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Calendar resource booking unavailable';
  END IF;
  IF current_booking.cancelled_at IS NOT NULL THEN RETURN; END IF;
  IF current_booking.ends_at<=clock_timestamp() THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Calendar resource booking has ended';
  END IF;
  UPDATE public.calendar_resource_bookings b SET cancelled_at=clock_timestamp()
    WHERE b.workspace_id=target AND b.id=booking;
END $$;

CREATE FUNCTION cancel_departing_member_calendar_bookings() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.calendar_resource_bookings b SET cancelled_at=NEW.occurred_at
    WHERE b.workspace_id=NEW.workspace_id AND b.member_id=NEW.member_id
      AND b.cancelled_at IS NULL AND b.ends_at>NEW.occurred_at;
  RETURN NEW;
END $$;
CREATE TRIGGER cancel_departing_member_calendar_bookings
  AFTER INSERT ON workspace_offboarding_events FOR EACH ROW
  EXECUTE FUNCTION cancel_departing_member_calendar_bookings();

REVOKE ALL ON FUNCTION calendar_resource_context(uuid),can_manage_calendar_resources(uuid),
  read_calendar_resources(uuid),save_calendar_resource(uuid,uuid,integer,text,text,text,boolean,text),
  read_calendar_resource_bookings(uuid,uuid,date,date),book_calendar_resource(uuid,uuid,uuid,timestamptz,timestamptz),
  cancel_calendar_resource_booking(uuid,uuid,uuid),cancel_departing_member_calendar_bookings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION can_manage_calendar_resources(uuid),read_calendar_resources(uuid),
  save_calendar_resource(uuid,uuid,integer,text,text,text,boolean,text),
  read_calendar_resource_bookings(uuid,uuid,date,date),book_calendar_resource(uuid,uuid,uuid,timestamptz,timestamptz),
  cancel_calendar_resource_booking(uuid,uuid,uuid) TO dashboard_runtime;
