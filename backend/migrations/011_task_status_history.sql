CREATE TABLE task_status_history (
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  task_version integer NOT NULL,
  actor_id uuid NOT NULL REFERENCES identities(id),
  previous_status text NOT NULL,
  status text NOT NULL CHECK (status <> previous_status),
  changed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, task_id, task_version),
  FOREIGN KEY (workspace_id, task_id) REFERENCES tasks(workspace_id, id)
);

ALTER TABLE task_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_status_history FORCE ROW LEVEL SECURITY;
CREATE POLICY visible_task_history ON task_status_history FOR SELECT USING (
  EXISTS (SELECT 1 FROM tasks t WHERE t.workspace_id=task_status_history.workspace_id AND t.id=task_status_history.task_id)
);
CREATE POLICY record_task_transition ON task_status_history FOR INSERT WITH CHECK (
  pg_trigger_depth() = 1 AND actor_id=app_user_id() AND EXISTS (
    SELECT 1 FROM tasks t WHERE t.workspace_id=task_status_history.workspace_id
    AND t.id=task_status_history.task_id AND t.version=task_status_history.task_version
  )
);
GRANT SELECT, INSERT ON task_status_history TO dashboard_runtime;

CREATE FUNCTION record_task_status_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_state text := CASE WHEN OLD.completed_at IS NULL THEN OLD.uncompleted_status ELSE 'done' END;
  next_state text := CASE WHEN NEW.completed_at IS NULL THEN NEW.uncompleted_status ELSE 'done' END;
BEGIN
  IF previous_state <> next_state THEN
    INSERT INTO task_status_history(workspace_id,task_id,task_version,actor_id,previous_status,status)
    VALUES(NEW.workspace_id,NEW.id,NEW.version,app_user_id(),previous_state,next_state);
  END IF;
  RETURN NULL;
END;
$$;

CREATE TRIGGER task_status_changed AFTER UPDATE OF uncompleted_status, completed_at ON tasks
FOR EACH ROW EXECUTE FUNCTION record_task_status_change();
