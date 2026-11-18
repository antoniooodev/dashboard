-- Fail rather than silently copying a filtered subset of private data.
SET LOCAL row_security = off;

ALTER TABLE login_flows ADD COLUMN fresh boolean NOT NULL DEFAULT false;
ALTER TABLE sessions ADD COLUMN authenticated_at timestamptz;
ALTER TABLE projects ADD COLUMN lead_id uuid,
  ADD FOREIGN KEY(workspace_id,lead_id) REFERENCES memberships(workspace_id,user_id);
UPDATE projects p SET lead_id=r.user_id FROM create_requests r
WHERE r.operation='project' AND r.workspace_id=p.workspace_id AND r.resource_id=p.id;
ALTER TABLE projects ALTER COLUMN lead_id SET DEFAULT app_user_id();

CREATE TABLE project_members (
  workspace_id uuid NOT NULL, project_id uuid NOT NULL, user_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,project_id,user_id),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships
);
INSERT INTO project_members SELECT workspace_id,id,lead_id FROM projects WHERE lead_id IS NOT NULL;
CREATE TABLE project_delegates (
  workspace_id uuid NOT NULL, project_id uuid NOT NULL, user_id uuid NOT NULL,
  PRIMARY KEY(workspace_id,project_id,user_id),
  FOREIGN KEY(workspace_id,project_id,user_id) REFERENCES project_members
);
CREATE TABLE project_team_events (
  workspace_id uuid NOT NULL, project_id uuid NOT NULL, revision integer NOT NULL,
  actor_id uuid NOT NULL, member_id uuid NOT NULL, previous_role text NOT NULL, role text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,project_id,revision),
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,member_id) REFERENCES memberships
);

CREATE TABLE task_notepads (
  workspace_id uuid NOT NULL, task_id uuid NOT NULL, author_id uuid NOT NULL,
  text text NOT NULL CHECK(length(text)<=10000), version integer NOT NULL,
  PRIMARY KEY(workspace_id,task_id,author_id),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks,
  FOREIGN KEY(workspace_id,author_id) REFERENCES memberships
);
INSERT INTO task_notepads SELECT workspace_id,id,owner_id,note_text,note_version FROM tasks WHERE note_version>0 OR note_text<>'';
ALTER TABLE tasks DROP COLUMN note_text, DROP COLUMN note_version,
  ADD COLUMN shared boolean NOT NULL DEFAULT false, ADD COLUMN assignee_id uuid,
  ADD CHECK(shared OR assignee_id IS NULL),
  ADD FOREIGN KEY(workspace_id,project_id,assignee_id) REFERENCES project_members ON DELETE SET NULL (assignee_id);
CREATE INDEX tasks_assignee ON tasks(workspace_id,project_id,assignee_id) WHERE shared;

CREATE TABLE assignment_events (
  workspace_id uuid NOT NULL, project_id uuid NOT NULL, task_id uuid NOT NULL, version integer NOT NULL,
  actor_id uuid NOT NULL, previous_assignee uuid, assignee_id uuid, occurred_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(workspace_id,task_id,version),
  FOREIGN KEY(workspace_id,task_id) REFERENCES tasks,
  FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
  FOREIGN KEY(workspace_id,actor_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,assignee_id) REFERENCES memberships,
  FOREIGN KEY(workspace_id,previous_assignee) REFERENCES memberships
);
CREATE INDEX assignment_inbox ON assignment_events(workspace_id,assignee_id,occurred_at DESC);
SET LOCAL row_security = on;

CREATE FUNCTION project_lead(w uuid,p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM projects WHERE workspace_id=w AND id=p AND lead_id=app_user_id())
$$;
ALTER TABLE project_delegates ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_delegates FORCE ROW LEVEL SECURITY;
CREATE POLICY read_delegation ON project_delegates FOR SELECT USING (
 permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'projects') AND (user_id=app_user_id() OR project_lead(workspace_id,project_id))
);
CREATE POLICY lead_delegation ON project_delegates FOR ALL USING(project_lead(workspace_id,project_id))
 WITH CHECK(project_lead(workspace_id,project_id) AND user_id<>app_user_id());
CREATE FUNCTION project_manager(w uuid,p uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT project_lead(w,p) OR EXISTS(SELECT 1 FROM project_delegates WHERE workspace_id=w AND project_id=p AND user_id=app_user_id())
$$;
ALTER TABLE project_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_members FORCE ROW LEVEL SECURITY;
CREATE POLICY read_roster ON project_members FOR SELECT USING (
 permitted_workspace(workspace_id) AND workspace_module_enabled(workspace_id,'projects') AND (user_id=app_user_id() OR project_manager(workspace_id,project_id))
);
CREATE POLICY add_member ON project_members FOR INSERT WITH CHECK(project_manager(workspace_id,project_id) AND
 EXISTS(SELECT 1 FROM memberships m JOIN identities i ON i.id=m.user_id WHERE m.workspace_id=project_members.workspace_id AND m.user_id=project_members.user_id AND m.active AND i.enabled));
CREATE POLICY remove_member ON project_members FOR DELETE USING(project_manager(workspace_id,project_id) AND
 NOT EXISTS(SELECT 1 FROM projects p WHERE p.workspace_id=project_members.workspace_id AND p.id=project_members.project_id AND p.lead_id=project_members.user_id));
GRANT SELECT,INSERT,DELETE ON project_members,project_delegates TO dashboard_runtime;

CREATE FUNCTION add_project_lead() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.lead_id IS NOT NULL THEN
  INSERT INTO project_members VALUES(NEW.workspace_id,NEW.id,NEW.lead_id);
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER project_lead_roster AFTER INSERT ON projects FOR EACH ROW EXECUTE FUNCTION add_project_lead();
CREATE TRIGGER provision_existing_lead AFTER UPDATE OF lead_id ON projects FOR EACH ROW
 WHEN (OLD.lead_id IS NULL AND NEW.lead_id IS NOT NULL) EXECUTE FUNCTION add_project_lead();
CREATE POLICY creator_is_lead ON projects AS RESTRICTIVE FOR INSERT WITH CHECK(lead_id=app_user_id());

ALTER TABLE project_team_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE project_team_events FORCE ROW LEVEL SECURITY;
CREATE POLICY managed_team_events ON project_team_events USING(project_manager(workspace_id,project_id))
 WITH CHECK(project_manager(workspace_id,project_id) AND actor_id=app_user_id());
GRANT SELECT,INSERT ON project_team_events TO dashboard_runtime;

DROP POLICY personal_tasks ON tasks;
CREATE POLICY visible_tasks ON tasks USING(permitted_workspace(workspace_id) AND (
 (NOT shared AND owner_id=app_user_id()) OR (shared AND (assignee_id=app_user_id() OR project_manager(workspace_id,project_id)))
));
CREATE POLICY personal_creation ON tasks AS RESTRICTIVE FOR INSERT WITH CHECK(NOT shared AND owner_id=app_user_id());
GRANT UPDATE(shared,assignee_id) ON tasks TO dashboard_runtime;
ALTER TABLE task_notepads ENABLE ROW LEVEL SECURITY;
ALTER TABLE task_notepads FORCE ROW LEVEL SECURITY;
CREATE POLICY private_notepads ON task_notepads USING(author_id=app_user_id() AND EXISTS(
 SELECT 1 FROM tasks t WHERE t.workspace_id=task_notepads.workspace_id AND t.id=task_notepads.task_id
));
GRANT SELECT,INSERT,UPDATE(text,version) ON task_notepads TO dashboard_runtime;

ALTER TABLE assignment_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE assignment_events FORCE ROW LEVEL SECURITY;
CREATE POLICY read_assignment_event ON assignment_events FOR SELECT USING(EXISTS(
 SELECT 1 FROM tasks t WHERE t.workspace_id=assignment_events.workspace_id AND t.id=assignment_events.task_id AND t.shared
));
CREATE POLICY append_assignment_event ON assignment_events FOR INSERT WITH CHECK(
 pg_trigger_depth()>0 AND actor_id=app_user_id() AND permitted_workspace(workspace_id)
);
GRANT SELECT,INSERT ON assignment_events TO dashboard_runtime;
CREATE FUNCTION check_task_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.shared AND (NOT NEW.shared OR OLD.project_id<>NEW.project_id) THEN
  RAISE EXCEPTION 'Shared task project is fixed' USING ERRCODE='23514';
 END IF;
 IF (OLD.shared,OLD.assignee_id) IS DISTINCT FROM (NEW.shared,NEW.assignee_id) THEN
  IF NOT OLD.shared THEN
   IF OLD.owner_id<>app_user_id() OR NEW.assignee_id IS DISTINCT FROM app_user_id() THEN
    RAISE EXCEPTION 'Private task sharing denied' USING ERRCODE='42501';
   END IF;
  ELSIF NOT project_manager(OLD.workspace_id,OLD.project_id) THEN
   RAISE EXCEPTION 'Assignment denied' USING ERRCODE='42501';
  END IF;
  NEW.version := OLD.version+1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER check_assignment BEFORE UPDATE OF shared,assignee_id,project_id ON tasks
 FOR EACH ROW EXECUTE FUNCTION check_task_assignment();
CREATE FUNCTION record_task_assignment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO assignment_events(workspace_id,project_id,task_id,version,actor_id,previous_assignee,assignee_id)
 VALUES(NEW.workspace_id,NEW.project_id,NEW.id,NEW.version,app_user_id(),OLD.assignee_id,NEW.assignee_id);
 RETURN NULL;
END $$;
CREATE TRIGGER record_assignment AFTER UPDATE OF shared,assignee_id ON tasks FOR EACH ROW
 WHEN ((OLD.shared,OLD.assignee_id) IS DISTINCT FROM (NEW.shared,NEW.assignee_id))
 EXECUTE FUNCTION record_task_assignment();
