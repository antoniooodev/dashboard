ALTER TABLE note_attachments
  ADD COLUMN version_of uuid,
  ADD COLUMN version_number integer,
  ADD COLUMN search_document tsvector,
  ADD CHECK ((version_of IS NULL AND version_number IS NULL) OR
    (version_of IS NOT NULL AND version_number IS NOT NULL AND version_of<>id AND
      folder_id IS NOT NULL AND ready AND trashed_at IS NOT NULL AND version_number>0)),
  ADD CHECK (search_document IS NULL OR (folder_id IS NOT NULL AND ready AND filename ~* '\.txt$'));

CREATE UNIQUE INDEX storage_file_version_order
  ON note_attachments(workspace_id,folder_id,version_of,version_number) WHERE version_of IS NOT NULL;
CREATE INDEX storage_file_search_document
  ON note_attachments USING gin(search_document) WHERE ready AND trashed_at IS NULL AND search_document IS NOT NULL;

GRANT UPDATE(version_of,version_number,search_document) ON note_attachments TO dashboard_runtime;
