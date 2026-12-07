CREATE TABLE task_work_logs (
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  author_id uuid NOT NULL,
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL,
  worked_on date NOT NULL CHECK (isfinite(worked_on)),
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  review_project_id uuid,
  decision text CHECK (decision IN ('approved','rejected')),
  decided_at timestamptz,
  reviewer_id uuid,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (workspace_id,id),
  UNIQUE (workspace_id,author_id,request_id),
  FOREIGN KEY (workspace_id,task_id) REFERENCES tasks(workspace_id,id),
  FOREIGN KEY (workspace_id,review_project_id) REFERENCES projects(workspace_id,id),
  FOREIGN KEY (workspace_id,author_id) REFERENCES memberships,
  FOREIGN KEY (workspace_id,reviewer_id) REFERENCES memberships,
  CHECK (author_id<>reviewer_id),
  CHECK ((decision IS NULL AND reviewer_id IS NULL AND decided_at IS NULL)
    OR (review_project_id IS NOT NULL AND decision IS NOT NULL AND reviewer_id IS NOT NULL AND decided_at IS NOT NULL))
);
CREATE INDEX task_work_logs_listing ON task_work_logs(workspace_id,task_id,created_at DESC,id DESC);

ALTER TABLE task_work_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_work_logs FORCE ROW LEVEL SECURITY;
CREATE POLICY read_task_work_logs ON task_work_logs FOR SELECT USING (
  EXISTS (SELECT FROM tasks t WHERE (t.workspace_id,t.id)=(task_work_logs.workspace_id,task_work_logs.task_id)
    AND (task_work_logs.author_id=app_user_id()
      OR (task_work_logs.review_project_id=t.project_id AND t.shared AND project_manager(t.workspace_id,t.project_id))))
);
CREATE POLICY add_own_task_work_logs ON task_work_logs FOR INSERT TO dashboard_runtime WITH CHECK (
  author_id=app_user_id() AND decision IS NULL AND worked_on<=current_date
  AND EXISTS (SELECT FROM tasks t WHERE (t.workspace_id,t.id)=(task_work_logs.workspace_id,task_work_logs.task_id)
    AND ((NOT t.shared AND task_work_logs.review_project_id IS NULL AND t.owner_id=app_user_id())
      OR (t.shared AND t.assignee_id=app_user_id()
        AND (task_work_logs.review_project_id IS NULL OR task_work_logs.review_project_id=t.project_id))))
);
CREATE POLICY review_task_work_logs ON task_work_logs FOR UPDATE TO CURRENT_USER USING (
  author_id<>app_user_id()
  AND EXISTS (SELECT FROM tasks t WHERE (t.workspace_id,t.id)=(task_work_logs.workspace_id,task_work_logs.task_id)
    AND t.shared AND t.project_id=task_work_logs.review_project_id AND permitted_workspace(t.workspace_id) AND workspace_module_enabled(t.workspace_id,'tasks')
    AND project_manager(t.workspace_id,t.project_id))
) WITH CHECK (reviewer_id=app_user_id() AND decision IS NOT NULL);
GRANT SELECT ON task_work_logs TO dashboard_runtime;
GRANT INSERT(workspace_id,task_id,author_id,request_id,worked_on,minutes,review_project_id) ON task_work_logs TO dashboard_runtime;

CREATE FUNCTION decide_task_work_log(target uuid, activity uuid, entry uuid, outcome text, session_digest text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE existing public.task_work_logs%ROWTYPE;
BEGIN
  IF outcome IS NULL OR outcome NOT IN ('approved','rejected') THEN
    RAISE EXCEPTION USING ERRCODE='PT400', MESSAGE='Invalid work log decision';
  END IF;
  IF public.permitted_workspace(target) IS NOT TRUE OR public.workspace_module_enabled(target,'tasks') IS NOT TRUE
    OR NOT EXISTS (SELECT FROM public.tasks t WHERE t.workspace_id=target AND t.id=activity
      AND t.shared AND public.project_manager(target,t.project_id)) THEN
    RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Work log unavailable';
  END IF;
  PERFORM public.require_workspace_module_mfa(session_digest);
  SELECT * INTO existing FROM public.task_work_logs l
    WHERE l.workspace_id=target AND l.task_id=activity AND l.id=entry AND l.review_project_id IS NOT NULL AND l.author_id<>public.app_user_id()
    FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='PT404', MESSAGE='Work log unavailable'; END IF;
  IF existing.decision IS NOT NULL THEN
    IF existing.decision=outcome AND existing.reviewer_id=public.app_user_id() THEN RETURN outcome; END IF;
    RAISE EXCEPTION USING ERRCODE='PT409', MESSAGE='Work log has already been reviewed';
  END IF;
  UPDATE public.task_work_logs l SET decision=outcome,decided_at=statement_timestamp(),reviewer_id=public.app_user_id()
    WHERE (l.workspace_id,l.id)=(target,entry);
  RETURN outcome;
END $$;

REVOKE ALL ON FUNCTION decide_task_work_log(uuid,uuid,uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION decide_task_work_log(uuid,uuid,uuid,text,text) TO dashboard_runtime;
