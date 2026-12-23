CREATE TABLE task_relationships (
  workspace_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL,
  target_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('parent','dependency')),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,task_id,kind,target_id),
  FOREIGN KEY (workspace_id,task_id) REFERENCES tasks(workspace_id,id) ON DELETE CASCADE,
  FOREIGN KEY (workspace_id,target_id) REFERENCES tasks(workspace_id,id) ON DELETE CASCADE,
  CHECK (task_id<>target_id)
);
CREATE UNIQUE INDEX task_relationship_parent ON task_relationships(workspace_id,task_id) WHERE kind='parent';
CREATE INDEX task_relationship_reverse ON task_relationships(workspace_id,target_id,kind,task_id);

ALTER TABLE task_relationships ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_relationships FORCE ROW LEVEL SECURITY;
CREATE POLICY task_relationship_commands ON task_relationships TO CURRENT_USER USING (true);
CREATE POLICY visible_task_relationships ON task_relationships FOR SELECT TO dashboard_runtime USING (
  EXISTS (SELECT FROM tasks t WHERE t.workspace_id=task_relationships.workspace_id AND t.id=task_relationships.task_id)
  AND EXISTS (SELECT FROM tasks t WHERE t.workspace_id=task_relationships.workspace_id AND t.id=task_relationships.target_id)
);
GRANT SELECT ON task_relationships TO dashboard_runtime;

CREATE FUNCTION task_relationship_editor(target_workspace uuid,source_task uuid) RETURNS tasks
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
DECLARE source public.tasks%ROWTYPE;
BEGIN
  IF public.permitted_workspace(target_workspace) IS NOT TRUE OR
     public.workspace_module_enabled(target_workspace,'tasks') IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='Task relationships unavailable';
  END IF;
  SELECT * INTO source FROM public.tasks t
    WHERE t.workspace_id=target_workspace AND t.id=source_task
      AND ((NOT t.shared AND t.owner_id=public.app_user_id()) OR
           (t.shared AND t.assignee_id=public.app_user_id()));
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Task unavailable for editing';
  END IF;
  RETURN source;
END $$;

CREATE FUNCTION task_relationship_target_visible(source tasks,target_task uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (
    SELECT FROM public.tasks t WHERE t.workspace_id=source.workspace_id AND t.id=target_task
      AND t.shared=source.shared
      AND ((NOT t.shared AND t.owner_id=source.owner_id) OR
           (t.shared AND t.project_id=source.project_id AND
              (t.assignee_id=public.app_user_id() OR public.project_manager(t.workspace_id,t.project_id))))
  )
$$;

CREATE FUNCTION validate_task_relationship(source tasks, target_task uuid) RETURNS void
LANGUAGE plpgsql STABLE SET search_path=pg_catalog,public AS $$
BEGIN
  IF public.task_relationship_target_visible(source,target_task) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Related task unavailable';
  END IF;
  IF EXISTS (
    WITH RECURSIVE reachable(id) AS (
      SELECT target_task
      UNION
      SELECT r.target_id FROM reachable node JOIN public.task_relationships r
        ON r.workspace_id=source.workspace_id AND r.task_id=node.id
    )
    SELECT FROM reachable WHERE id=source.id
  ) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Task relationship creates a cycle';
  END IF;
END $$;

CREATE FUNCTION set_task_parent(target_workspace uuid,source_task uuid,parent uuid,expected uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE source public.tasks%ROWTYPE; existing public.task_relationships%ROWTYPE; saved uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target_workspace::text,6611));
  source := public.task_relationship_editor(target_workspace,source_task);
  SELECT * INTO existing FROM public.task_relationships r
    WHERE r.workspace_id=target_workspace AND r.task_id=source_task AND r.kind='parent';
  IF existing.target_id IS NOT DISTINCT FROM parent THEN
    IF parent IS NOT NULL AND public.task_relationship_target_visible(source,parent) IS NOT TRUE THEN
      RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Related task unavailable';
    END IF;
    RETURN existing.id;
  END IF;
  IF existing.id IS DISTINCT FROM expected AND
     (expected IS NOT NULL OR public.task_relationship_target_visible(source,existing.target_id)) THEN
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Task parent changed';
  END IF;
  DELETE FROM public.task_relationships r WHERE r.workspace_id=target_workspace AND r.id=existing.id;
  IF parent IS NULL THEN RETURN NULL; END IF;
  PERFORM public.validate_task_relationship(source,parent);
  INSERT INTO public.task_relationships(workspace_id,task_id,target_id,kind)
    VALUES(target_workspace,source_task,parent,'parent') RETURNING id INTO saved;
  RETURN saved;
END $$;

CREATE FUNCTION save_task_dependency(target_workspace uuid,source_task uuid,target_task uuid,receipt uuid,replay boolean)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE source public.tasks%ROWTYPE; saved uuid;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target_workspace::text,6611));
  source := public.task_relationship_editor(target_workspace,source_task);
  IF public.task_relationship_target_visible(source,target_task) IS NOT TRUE THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Related task unavailable';
  END IF;
  SELECT r.id INTO saved FROM public.task_relationships r
    WHERE r.workspace_id=target_workspace AND r.task_id=source_task AND r.target_id=target_task AND r.kind='dependency';
  IF saved IS NOT NULL OR replay THEN RETURN saved; END IF;
  PERFORM public.validate_task_relationship(source,target_task);
  INSERT INTO public.task_relationships(workspace_id,id,task_id,target_id,kind)
    VALUES(target_workspace,receipt,source_task,target_task,'dependency') RETURNING id INTO saved;
  RETURN saved;
END $$;

CREATE FUNCTION delete_task_dependency(target_workspace uuid,source_task uuid,relation uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(target_workspace::text,6611));
  PERFORM public.task_relationship_editor(target_workspace,source_task);
  DELETE FROM public.task_relationships r
    WHERE r.workspace_id=target_workspace AND r.task_id=source_task AND r.id=relation AND r.kind='dependency';
END $$;

CREATE FUNCTION clear_reclassified_task_relationships() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.shared IS DISTINCT FROM NEW.shared OR OLD.owner_id IS DISTINCT FROM NEW.owner_id
     OR (OLD.shared AND OLD.project_id IS DISTINCT FROM NEW.project_id) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(OLD.workspace_id::text,6611));
    DELETE FROM public.task_relationships r
      WHERE r.workspace_id=OLD.workspace_id AND (r.task_id=OLD.id OR r.target_id=OLD.id);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_reclassified_task_relationships
  AFTER UPDATE OF shared,owner_id,project_id ON tasks
  FOR EACH ROW EXECUTE FUNCTION clear_reclassified_task_relationships();

REVOKE ALL ON FUNCTION task_relationship_editor(uuid,uuid),task_relationship_target_visible(tasks,uuid),
  validate_task_relationship(tasks,uuid),
  set_task_parent(uuid,uuid,uuid,uuid),save_task_dependency(uuid,uuid,uuid,uuid,boolean),
  delete_task_dependency(uuid,uuid,uuid),clear_reclassified_task_relationships() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION set_task_parent(uuid,uuid,uuid,uuid),save_task_dependency(uuid,uuid,uuid,uuid,boolean),
  delete_task_dependency(uuid,uuid,uuid) TO dashboard_runtime;

ALTER TABLE tasks ADD COLUMN milestone boolean NOT NULL DEFAULT false,
  ADD COLUMN series_id uuid,
  ADD COLUMN series_ordinal smallint,
  ADD COLUMN series_size smallint,
  ADD FOREIGN KEY (workspace_id,series_id) REFERENCES tasks(workspace_id,id),
  ADD CONSTRAINT task_series_instance CHECK (
    num_nonnulls(series_id,series_ordinal,series_size)=0
    OR (num_nonnulls(series_id,series_ordinal,series_size)=3 AND series_size BETWEEN 2 AND 100
      AND series_ordinal BETWEEN 1 AND series_size AND ((series_ordinal=1)=(series_id=id)))
  ),
  ADD UNIQUE (workspace_id,series_id,series_ordinal);
GRANT INSERT(milestone,series_id,series_ordinal,series_size),UPDATE(milestone) ON tasks TO dashboard_runtime;
CREATE TRIGGER task_milestone_editor BEFORE UPDATE OF milestone
  ON tasks FOR EACH ROW EXECUTE FUNCTION check_shared_task_editor();
