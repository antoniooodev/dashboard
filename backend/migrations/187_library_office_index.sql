-- The search reads Word, Excel, PowerPoint and CSV files as well.
ALTER TABLE note_attachments
  DROP CONSTRAINT library_text_search_document,
  ADD CONSTRAINT library_text_search_document
    CHECK (search_document IS NULL OR (folder_id IS NOT NULL AND ready AND filename ~* '\.(txt|md|csv|pdf|docx|xlsx|pptx)$'));
