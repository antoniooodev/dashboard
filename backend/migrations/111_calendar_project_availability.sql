CREATE TABLE calendar_project_availability_sharing (
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  shared_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (workspace_id,project_id,user_id),
  FOREIGN KEY (workspace_id,project_id,user_id) REFERENCES project_members ON DELETE CASCADE
);
ALTER TABLE calendar_project_availability_sharing ENABLE ROW LEVEL SECURITY;
ALTER TABLE calendar_project_availability_sharing FORCE ROW LEVEL SECURITY;
CREATE POLICY calendar_availability_commands ON calendar_project_availability_sharing TO CURRENT_USER USING (true);

CREATE FUNCTION calendar_availability_context(target uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT public.permitted_workspace(target)
    AND public.active_workspace_member(public.app_user_id(),target)
    AND public.workspace_module_enabled(target,'calendar')
    AND public.workspace_module_enabled(target,'projects')
$$;

CREATE FUNCTION list_calendar_availability_sharing(target uuid)
RETURNS TABLE(project_id uuid,name text,enabled boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.calendar_availability_context(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar availability unavailable';
  END IF;
  RETURN QUERY SELECT m.project_id,p.name,s.user_id IS NOT NULL
  FROM public.project_members m JOIN public.projects p ON p.workspace_id=m.workspace_id AND p.id=m.project_id
  LEFT JOIN public.calendar_project_availability_sharing s
    ON s.workspace_id=m.workspace_id AND s.project_id=m.project_id AND s.user_id=m.user_id
  WHERE m.workspace_id=target AND m.user_id=public.app_user_id()
  ORDER BY lower(p.name),p.id;
END $$;

CREATE FUNCTION set_calendar_availability_sharing(target uuid,project uuid,enabled boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id();
BEGIN
  IF public.calendar_availability_context(target) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Calendar availability unavailable';
  END IF;
  IF NOT EXISTS (SELECT FROM public.project_members m
      WHERE m.workspace_id=target AND m.project_id=project AND m.user_id=actor) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Project membership unavailable';
  END IF;
  IF enabled IS NULL THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid Calendar sharing preference';
  END IF;
  IF enabled THEN
    INSERT INTO public.calendar_project_availability_sharing(workspace_id,project_id,user_id)
      VALUES(target,project,actor) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.calendar_project_availability_sharing s
      WHERE s.workspace_id=target AND s.project_id=project AND s.user_id=actor;
  END IF;
  RETURN enabled;
END $$;

-- Only the guarded command below can enter this function. The function-local
-- setting restores the requester's context automatically on every exit.
CREATE FUNCTION calendar_member_is_busy(target uuid,member uuid,slots tstzrange[],excluded uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public SET "app.user_id" TO '' AS $$
DECLARE busy boolean; zone text;
BEGIN
  PERFORM set_config('app.user_id',member::text,true);
  SELECT coalesce((SELECT p.timezone FROM public.profile_preferences p WHERE p.user_id=member),'UTC') INTO zone;
  SELECT EXISTS (
    SELECT FROM public.calendar_entries c JOIN public.calendar_events e USING (workspace_id,id)
    WHERE c.workspace_id=target AND NOT c.cancelled AND c.id IS DISTINCT FROM excluded
      AND c.response IS DISTINCT FROM 'declined'
      AND (e.organizer_id=member OR c.response IN ('accepted','tentative'))
      AND EXISTS (
        SELECT FROM unnest(slots) AS candidate(slot)
        WHERE coalesce(e.starts_at,e.event_day::timestamp AT TIME ZONE zone)<upper(candidate.slot)
          AND coalesce(e.ends_at,(coalesce(e.event_last_day,e.event_day)+1)::timestamp AT TIME ZONE zone)>lower(candidate.slot)
      )
  ) INTO busy;
  RETURN busy;
END $$;

CREATE FUNCTION check_project_calendar_availability(target uuid,project uuid,drafts jsonb,
  participants uuid[],excluded uuid)
RETURNS TABLE(id uuid,name text,status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE actor uuid := public.app_user_id(); slots tstzrange[]; eligible uuid[];
BEGIN
  IF public.calendar_availability_context(target) IS NOT TRUE OR
     public.project_manager(target,project) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Project availability denied';
  END IF;
  IF jsonb_typeof(drafts) IS DISTINCT FROM 'array' OR jsonb_array_length(drafts) NOT BETWEEN 1 AND 100
     OR cardinality(participants)>100 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid Calendar availability scope';
  END IF;
  IF excluded IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.calendar_entries e WHERE e.workspace_id=target AND e.project_id=project
      AND e.id=excluded AND e.can_edit
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Calendar event unavailable';
  END IF;

  SELECT array_agg(m.user_id) INTO eligible
    FROM public.project_members m
    WHERE m.workspace_id=target AND m.project_id=project AND m.user_id<>actor
      AND public.active_workspace_member(m.user_id,target)
      AND (m.user_id=ANY(participants) OR (participants IS NULL AND (excluded IS NULL OR EXISTS (
        SELECT FROM public.calendar_invitations i
        WHERE i.workspace_id=target AND i.project_id=project AND i.event_id=excluded AND i.user_id=m.user_id
      ))));
  IF coalesce(cardinality(eligible),0)>100 OR (participants IS NOT NULL AND EXISTS (
    SELECT FROM unnest(participants) AS requested(user_id)
    WHERE requested.user_id IS NULL OR
      (requested.user_id<>actor AND NOT coalesce(requested.user_id=ANY(eligible),false))
  )) THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Choose up to 100 active project members';
  END IF;

  SELECT array_agg(tstzrange(coalesce(t."start",t.day::timestamptz),
    coalesce(t."end",(coalesce(t."lastDay",t.day)+1)::timestamptz),'[)')) INTO slots
  FROM jsonb_to_recordset(drafts) AS t(day date, "lastDay" date, "start" timestamptz, "end" timestamptz);
  RETURN QUERY SELECT i.id,i.name,
    CASE WHEN s.user_id IS NULL THEN 'not_shared'
         WHEN public.calendar_member_is_busy(target,i.id,slots,excluded) THEN 'busy'
         ELSE 'free' END
    FROM public.identities i
    LEFT JOIN public.calendar_project_availability_sharing s
      ON s.workspace_id=target AND s.project_id=project AND s.user_id=i.id
    WHERE i.id=ANY(eligible)
    ORDER BY lower(i.name),i.id;
END $$;

REVOKE ALL ON FUNCTION calendar_availability_context(uuid),list_calendar_availability_sharing(uuid),
  set_calendar_availability_sharing(uuid,uuid,boolean),calendar_member_is_busy(uuid,uuid,tstzrange[],uuid),
  check_project_calendar_availability(uuid,uuid,jsonb,uuid[],uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION list_calendar_availability_sharing(uuid),
  set_calendar_availability_sharing(uuid,uuid,boolean),
  check_project_calendar_availability(uuid,uuid,jsonb,uuid[],uuid) TO dashboard_runtime;
