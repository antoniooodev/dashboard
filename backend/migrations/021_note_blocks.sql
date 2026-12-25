ALTER TABLE note_pages ADD blocks jsonb CHECK (blocks IS NULL OR jsonb_typeof(blocks)='object');
ALTER TABLE note_revisions ADD blocks jsonb CHECK (blocks IS NULL OR jsonb_typeof(blocks)='object');
GRANT INSERT(blocks),UPDATE(blocks) ON note_pages TO dashboard_runtime;
CREATE OR REPLACE FUNCTION append_note_revision() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 INSERT INTO public.note_revisions(workspace_id,page_id,version,owner_id,title,content,archived,updated_at,tags,blocks)
 VALUES(NEW.workspace_id,NEW.id,NEW.version,NEW.owner_id,NEW.title,NEW.content,NEW.archived,NEW.updated_at,NEW.tags,NEW.blocks);
 RETURN NULL;
END $$;
