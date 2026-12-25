ALTER TABLE tasks
  ADD COLUMN note_text text NOT NULL DEFAULT '' CHECK (char_length(note_text) <= 10000),
  ADD COLUMN note_version integer NOT NULL DEFAULT 0;

GRANT UPDATE (note_text, note_version) ON tasks TO dashboard_runtime;
