ALTER TABLE note_attachments ADD COLUMN purging boolean NOT NULL DEFAULT false,
 ADD CHECK(NOT purging OR (ready AND trashed_at IS NOT NULL AND NOT shared_with_page));
GRANT UPDATE(purging) ON note_attachments TO dashboard_runtime;
