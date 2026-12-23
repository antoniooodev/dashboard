-- Existing completion timestamps remain authoritative for completed work.
ALTER TABLE tasks
  ADD COLUMN uncompleted_status text NOT NULL DEFAULT 'todo'
    CHECK (uncompleted_status IN ('backlog','todo','in_progress','in_review','cancelled')),
  ADD CONSTRAINT completed_task_stage CHECK (completed_at IS NULL OR uncompleted_status='todo'),
  DROP CONSTRAINT tasks_priority_check,
  ADD CONSTRAINT tasks_priority_check CHECK (priority IN ('Bassa','Media','Alta','Urgente'));

GRANT UPDATE (uncompleted_status) ON tasks TO dashboard_runtime;
