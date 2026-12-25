CREATE TABLE note_comment_mentions (
  workspace_id uuid NOT NULL,
  page_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  PRIMARY KEY(workspace_id,id),
  UNIQUE(workspace_id,page_id,comment_id,recipient_id),
  FOREIGN KEY(workspace_id,page_id,comment_id) REFERENCES note_comments ON DELETE CASCADE,
  FOREIGN KEY(workspace_id,recipient_id) REFERENCES memberships
);
CREATE INDEX note_comment_mentions_recipient ON note_comment_mentions(workspace_id,recipient_id,occurred_at DESC,id DESC);

ALTER TABLE note_comment_mentions ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_comment_mentions FORCE ROW LEVEL SECURITY;
CREATE POLICY issue_note_comment_mention ON note_comment_mentions FOR INSERT TO CURRENT_USER
  WITH CHECK (permitted_workspace(workspace_id) AND notes_enabled(workspace_id));
CREATE POLICY read_note_comment_mention ON note_comment_mentions FOR SELECT TO dashboard_runtime
  USING (recipient_id=app_user_id() AND EXISTS(
    SELECT FROM visible_note_pages p WHERE (p.workspace_id,p.id)=(note_comment_mentions.workspace_id,note_comment_mentions.page_id)
      AND NOT p.archived
  ));
CREATE POLICY acknowledge_note_comment_mention ON note_comment_mentions FOR UPDATE TO dashboard_runtime
  USING (recipient_id=app_user_id() AND EXISTS(
    SELECT FROM visible_note_pages p WHERE (p.workspace_id,p.id)=(note_comment_mentions.workspace_id,note_comment_mentions.page_id)
      AND NOT p.archived
  ));
GRANT SELECT, UPDATE(read_at) ON note_comment_mentions TO dashboard_runtime;

CREATE POLICY note_mention_team_roster ON workspace_team_members FOR SELECT TO CURRENT_USER
  USING (permitted_workspace(workspace_id) AND team_id::text=current_setting('app.note_mention_team',true));
CREATE POLICY author_note_comment_for_mention ON note_comments FOR SELECT TO CURRENT_USER
  USING (author_id=app_user_id() AND EXISTS(
    SELECT FROM visible_note_pages p WHERE (p.workspace_id,p.id)=(note_comments.workspace_id,note_comments.page_id)
      AND NOT p.archived
  ));

CREATE FUNCTION note_mention_audience(target uuid, page uuid, recipients uuid[], search text)
RETURNS TABLE(id uuid,name text)
LANGUAGE plpgsql SET search_path=pg_catalog,public SET app.note_mention_team='' AS $$
DECLARE audience record;
BEGIN
  SELECT p.owner_id,s.scope,s.project_id,s.team_id INTO audience
  FROM public.visible_note_pages v JOIN public.note_pages p ON (p.workspace_id,p.id)=(v.workspace_id,v.id)
  LEFT JOIN public.note_sharing s ON (s.workspace_id,s.page_id)=(p.workspace_id,p.id)
  WHERE v.workspace_id=target AND v.id=page AND NOT v.archived;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  PERFORM set_config('app.note_mention_team',coalesce(audience.team_id::text,''),true);
  RETURN QUERY
    SELECT i.id,i.name FROM public.memberships m JOIN public.identities i ON i.id=m.user_id
    WHERE m.workspace_id=target AND m.active AND i.enabled AND i.id<>public.app_user_id()
      AND (recipients IS NULL OR i.id=ANY(recipients))
      AND (search IS NULL OR strpos(lower(i.name),lower(search))>0)
      AND (i.id=audience.owner_id OR audience.scope='workspace'
        OR (audience.scope='named' AND EXISTS(
          SELECT FROM public.note_readers r WHERE r.workspace_id=target AND r.page_id=page AND r.user_id=i.id
        ))
        OR (audience.scope='project' AND public.workspace_module_enabled(target,'projects') AND EXISTS(
          SELECT FROM public.project_members r WHERE r.workspace_id=target AND r.project_id=audience.project_id AND r.user_id=i.id
        ))
        OR (audience.scope='team' AND EXISTS(
          SELECT FROM public.workspace_team_members r WHERE r.workspace_id=target AND r.team_id=audience.team_id AND r.user_id=i.id
        )))
    ORDER BY lower(i.name),i.id LIMIT 15;
END $$;

CREATE FUNCTION search_note_comment_mentions(target uuid, page uuid, search text)
RETURNS TABLE(id uuid,name text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
  SELECT a.id,a.name FROM public.note_mention_audience(target,page,NULL,btrim(search)) a
  WHERE char_length(btrim(search)) BETWEEN 1 AND 100;
$$;

CREATE FUNCTION issue_note_comment_mentions(target uuid, page uuid, comment uuid, recipients uuid[])
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE allowed uuid[];
BEGIN
  IF cardinality(recipients) NOT BETWEEN 1 AND 10 OR recipients IS NULL
    OR NOT EXISTS(SELECT FROM public.note_comments c WHERE c.workspace_id=target AND c.page_id=page
      AND c.id=comment AND c.author_id=public.app_user_id()) THEN
    RETURN false;
  END IF;
  SELECT array_agg(a.id) INTO allowed FROM public.note_mention_audience(target,page,recipients,NULL) a;
  IF cardinality(recipients) IS DISTINCT FROM cardinality(allowed) THEN
    RETURN false;
  END IF;
  INSERT INTO public.note_comment_mentions(workspace_id,page_id,comment_id,recipient_id)
    SELECT target,page,comment,id FROM unnest(allowed) id
    ON CONFLICT(workspace_id,page_id,comment_id,recipient_id) DO NOTHING;
  RETURN true;
END $$;

REVOKE ALL ON FUNCTION note_mention_audience(uuid,uuid,uuid[],text),
  search_note_comment_mentions(uuid,uuid,text), issue_note_comment_mentions(uuid,uuid,uuid,uuid[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION search_note_comment_mentions(uuid,uuid,text),
  issue_note_comment_mentions(uuid,uuid,uuid,uuid[]) TO dashboard_runtime;
