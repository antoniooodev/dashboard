CREATE FUNCTION move_note_page(
  target_workspace uuid, target_page uuid, destination uuid, expected_version integer
) RETURNS public.note_pages
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  actor uuid := public.app_user_id();
  current_page public.note_pages%ROWTYPE;
BEGIN
  IF public.permitted_workspace(target_workspace) IS NOT TRUE
    OR public.notes_enabled(target_workspace) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Notes access denied';
  END IF;
  IF target_page IS NULL OR expected_version IS NULL OR expected_version<1 THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid page move';
  END IF;

  -- Serialize moves before reading any page in the hierarchy.
  PERFORM pg_advisory_xact_lock(hashtextextended(target_workspace::text || ':' || actor::text,7034));
  SELECT p.* INTO current_page FROM public.note_pages p
  WHERE p.workspace_id=target_workspace AND p.owner_id=actor AND p.id=target_page FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Page unavailable';
  END IF;
  IF current_page.archived THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Archived page cannot be moved';
  END IF;
  IF current_page.parent_id IS NOT DISTINCT FROM destination THEN
    RETURN current_page;
  END IF;
  IF current_page.version<>expected_version OR current_page.version=2147483647 THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Page version changed';
  END IF;

  IF destination IS NOT NULL THEN
    PERFORM 1 FROM public.note_pages p
    WHERE p.workspace_id=target_workspace AND p.owner_id=actor AND p.id=destination AND NOT p.archived
    FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Destination unavailable';
    END IF;
    IF EXISTS (
      WITH RECURSIVE ancestors AS (
        SELECT destination AS id
        UNION
        SELECT p.parent_id FROM ancestors a JOIN public.note_pages p ON p.id=a.id
        WHERE p.workspace_id=target_workspace AND p.owner_id=actor AND p.parent_id IS NOT NULL
      ) SELECT FROM ancestors WHERE id=target_page
    ) THEN
      RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Page move would create a cycle';
    END IF;
  END IF;

  UPDATE public.note_pages p SET parent_id=destination,version=p.version+1,updated_at=clock_timestamp()
  WHERE p.workspace_id=target_workspace AND p.owner_id=actor AND p.id=target_page
  RETURNING p.* INTO current_page;
  RETURN current_page;
END $$;

REVOKE ALL ON FUNCTION move_note_page(uuid,uuid,uuid,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION move_note_page(uuid,uuid,uuid,integer) TO dashboard_runtime;
