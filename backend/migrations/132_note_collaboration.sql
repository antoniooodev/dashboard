ALTER TABLE note_readers ADD COLUMN can_edit boolean NOT NULL DEFAULT false;
ALTER TABLE note_sharing_events ADD COLUMN editors uuid[] NOT NULL DEFAULT '{}';

CREATE VIEW collaborative_note_pages WITH (security_barrier=true) AS
SELECT p.workspace_id,p.id,p.blocks,p.content,p.version
FROM visible_note_pages p
JOIN note_sharing s ON (s.workspace_id,s.page_id)=(p.workspace_id,p.id)
WHERE NOT p.archived AND s.scope='named' AND EXISTS (
  SELECT FROM note_readers r WHERE (r.workspace_id,r.page_id)=(p.workspace_id,p.id)
    AND r.can_edit AND (p.owned OR r.user_id=app_user_id())
);
GRANT SELECT ON collaborative_note_pages TO dashboard_runtime;

CREATE TABLE note_collaboration_events (
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  version integer NOT NULL,
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,page_id,version),
  FOREIGN KEY(workspace_id,page_id,version) REFERENCES note_revisions ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships
);
ALTER TABLE note_collaboration_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_collaboration_events FORCE ROW LEVEL SECURITY;
CREATE POLICY note_collaboration_event_writer ON note_collaboration_events FOR INSERT TO CURRENT_USER
  WITH CHECK (permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND actor_id=app_user_id());

CREATE POLICY note_collaborative_update ON note_pages FOR UPDATE TO CURRENT_USER USING (
  permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND NOT archived
  AND EXISTS (
    SELECT FROM note_readers r JOIN note_sharing s USING(workspace_id,page_id)
    WHERE (r.workspace_id,r.page_id)=(note_pages.workspace_id,note_pages.id)
      AND s.scope='named' AND r.can_edit AND (note_pages.owner_id=app_user_id() OR r.user_id=app_user_id())
  )
);

CREATE FUNCTION save_note_collaboration(target uuid, page uuid, expected integer, document jsonb, plain_text text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE current_note record; saved integer;
BEGIN
  SELECT p.version,p.blocks INTO current_note FROM public.collaborative_note_pages p
    WHERE (p.workspace_id,p.id)=(target,page);
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404',MESSAGE='Shared editor unavailable';
  END IF;
  IF current_note.blocks=document THEN
    RETURN current_note.version;
  END IF;
  UPDATE public.note_pages p
    SET blocks=document,content=plain_text,version=p.version+1,updated_at=clock_timestamp()
    WHERE (p.workspace_id,p.id)=(target,page) AND p.version=expected AND NOT p.archived
    RETURNING p.version INTO saved;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Note version changed';
  END IF;
  INSERT INTO public.note_collaboration_events(workspace_id,page_id,version,actor_id)
    VALUES(target,page,saved,public.app_user_id());
  RETURN saved;
END $$;
REVOKE ALL ON FUNCTION save_note_collaboration(uuid,uuid,integer,jsonb,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION save_note_collaboration(uuid,uuid,integer,jsonb,text) TO dashboard_runtime;
