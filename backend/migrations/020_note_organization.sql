ALTER TABLE note_pages ADD tags text[] NOT NULL DEFAULT '{}' CHECK(cardinality(tags)<=12),
  ADD favorite boolean NOT NULL DEFAULT false;
ALTER TABLE note_revisions ADD tags text[] NOT NULL DEFAULT '{}';
GRANT INSERT(tags),UPDATE(tags,favorite) ON note_pages TO dashboard_runtime;

CREATE OR REPLACE FUNCTION append_note_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO public.note_revisions(workspace_id,page_id,version,owner_id,title,content,archived,updated_at,tags)
 VALUES(NEW.workspace_id,NEW.id,NEW.version,NEW.owner_id,NEW.title,NEW.content,NEW.archived,NEW.updated_at,NEW.tags);
 RETURN NULL;
END $$;
