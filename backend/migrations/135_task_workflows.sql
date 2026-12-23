CREATE TABLE task_workflow_revisions (
  workspace_id uuid NOT NULL REFERENCES workspaces,
  revision integer NOT NULL CHECK (revision>0),
  blocked_transitions text[] NOT NULL CHECK (cardinality(blocked_transitions)<=30),
  actor_id uuid NOT NULL REFERENCES identities,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(workspace_id,revision)
);

ALTER TABLE task_workflow_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_workflow_revisions FORCE ROW LEVEL SECURITY;
CREATE POLICY task_workflow_operations ON task_workflow_revisions TO CURRENT_USER USING (true);
CREATE POLICY read_task_workflow ON task_workflow_revisions FOR SELECT TO dashboard_runtime USING (
  permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'tasks')
);
GRANT SELECT(workspace_id,revision,blocked_transitions) ON task_workflow_revisions TO dashboard_runtime;

CREATE FUNCTION change_task_workflow(target uuid,session_digest text,expected integer,blocked text[])
RETURNS TABLE(revision integer,blocked_transitions text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE states constant text[] := ARRAY['backlog','todo','in_progress','in_review','done','cancelled'];
        previous public.task_workflow_revisions%ROWTYPE;
        canonical text[];
        current_revision integer;
        actor uuid := public.app_user_id();
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,5321));
  PERFORM public.require_workspace_template_publisher(target,'tasks',session_digest);
  IF expected IS NULL OR expected<0 OR blocked IS NULL OR cardinality(blocked)>30 OR EXISTS (
    SELECT FROM unnest(blocked) AS edge(value)
    WHERE value IS NULL OR cardinality(string_to_array(value,':'))<>2
      OR split_part(value,':',1)<>ALL(states) OR split_part(value,':',2)<>ALL(states)
      OR split_part(value,':',1)=split_part(value,':',2)
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Invalid task transitions';
  END IF;
  SELECT ARRAY(SELECT DISTINCT value FROM unnest(blocked) AS edge(value) ORDER BY value) INTO canonical;
  IF cardinality(canonical)<>cardinality(blocked) THEN
    RAISE EXCEPTION USING ERRCODE='PT400',MESSAGE='Duplicate task transitions';
  END IF;
  SELECT r.* INTO previous FROM public.task_workflow_revisions r
    WHERE r.workspace_id=target ORDER BY r.revision DESC LIMIT 1;
  current_revision := coalesce(previous.revision,0);
  IF canonical=coalesce(previous.blocked_transitions,ARRAY[]::text[]) AND (
    expected=current_revision OR (current_revision-expected=1 AND previous.actor_id=actor)
  ) THEN
    RETURN QUERY SELECT current_revision,canonical;
    RETURN;
  END IF;
  IF expected<>current_revision THEN
    RAISE EXCEPTION USING ERRCODE='PT409',MESSAGE='Task workflow changed';
  END IF;
  INSERT INTO public.task_workflow_revisions(workspace_id,revision,blocked_transitions,actor_id)
    VALUES(target,current_revision+1,canonical,actor);
  RETURN QUERY SELECT current_revision+1,canonical;
END $$;
REVOKE ALL ON FUNCTION change_task_workflow(uuid,text,integer,text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION change_task_workflow(uuid,text,integer,text[]) TO dashboard_runtime;

CREATE FUNCTION enforce_task_workflow() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE previous_state text := CASE WHEN OLD.completed_at IS NULL THEN OLD.uncompleted_status ELSE 'done' END;
        next_state text := CASE WHEN NEW.completed_at IS NULL THEN NEW.uncompleted_status ELSE 'done' END;
        blocked text[];
BEGIN
  IF previous_state=next_state THEN RETURN NEW; END IF;
  SELECT r.blocked_transitions INTO blocked FROM public.task_workflow_revisions r
    WHERE r.workspace_id=OLD.workspace_id ORDER BY r.revision DESC LIMIT 1;
  IF (previous_state||':'||next_state)=ANY(blocked) THEN
    RAISE EXCEPTION USING ERRCODE='PT422',MESSAGE='Task transition blocked by workspace workflow';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER task_workflow_transition BEFORE UPDATE OF uncompleted_status,completed_at ON tasks
FOR EACH ROW EXECUTE FUNCTION enforce_task_workflow();
