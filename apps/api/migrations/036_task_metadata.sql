ALTER TABLE tasks
  ADD COLUMN description text NOT NULL DEFAULT '' CHECK(length(description)<=4000),
  ADD COLUMN starts_on date,
  ADD COLUMN tags text[] NOT NULL DEFAULT '{}' CHECK(cardinality(tags)<=12 AND array_position(tags,NULL) IS NULL),
  ADD COLUMN checklist jsonb NOT NULL DEFAULT '[]' CHECK(
    CASE WHEN jsonb_typeof(checklist)='array' THEN jsonb_array_length(checklist)<=24 ELSE false END
  ),
  ADD CONSTRAINT task_start_before_due CHECK(starts_on<=due);

GRANT UPDATE(description,starts_on,tags,checklist) ON tasks TO dashboard_runtime;
CREATE OR REPLACE TRIGGER shared_task_editor
  BEFORE UPDATE OF title,project_id,due,priority,completed_at,uncompleted_status,description,starts_on,tags,checklist
  ON tasks FOR EACH ROW EXECUTE FUNCTION check_shared_task_editor();
