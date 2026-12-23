CREATE TABLE workspace_teams (
 workspace_id uuid NOT NULL REFERENCES workspaces, id uuid NOT NULL DEFAULT gen_random_uuid(),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100), PRIMARY KEY(workspace_id,id),
 UNIQUE(workspace_id,name)
);
CREATE TABLE workspace_team_members (
 workspace_id uuid NOT NULL, team_id uuid NOT NULL, user_id uuid NOT NULL,
 PRIMARY KEY(workspace_id,team_id,user_id),
 FOREIGN KEY(workspace_id,team_id) REFERENCES workspace_teams ON DELETE CASCADE,
 FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE workspace_teams ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_teams FORCE ROW LEVEL SECURITY;
ALTER TABLE workspace_team_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE workspace_team_members FORCE ROW LEVEL SECURITY;
CREATE POLICY own_team_memberships ON workspace_team_members FOR SELECT USING(permitted_workspace(workspace_id) AND user_id=app_user_id());
CREATE POLICY my_teams ON workspace_teams FOR SELECT USING(permitted_workspace(workspace_id) AND EXISTS(
 SELECT FROM workspace_team_members m WHERE m.workspace_id=workspace_teams.workspace_id AND m.team_id=workspace_teams.id AND m.user_id=app_user_id()
));
GRANT SELECT ON workspace_teams,workspace_team_members TO dashboard_runtime;

CREATE TABLE note_sharing (
 workspace_id uuid NOT NULL, page_id uuid NOT NULL, owner_id uuid NOT NULL,
 scope text NOT NULL CHECK(scope IN ('private','workspace','named','project','team')),
 project_id uuid, team_id uuid, revision integer NOT NULL CHECK(revision>0),
 PRIMARY KEY(workspace_id,page_id),
 FOREIGN KEY(workspace_id,owner_id,page_id) REFERENCES note_pages(workspace_id,owner_id,id),
 FOREIGN KEY(workspace_id,project_id) REFERENCES projects,
 FOREIGN KEY(workspace_id,team_id) REFERENCES workspace_teams,
 CHECK((scope='project')=(project_id IS NOT NULL) AND (scope='team')=(team_id IS NOT NULL))
);
CREATE TABLE note_readers (
 workspace_id uuid NOT NULL, page_id uuid NOT NULL, owner_id uuid NOT NULL, user_id uuid NOT NULL,
 PRIMARY KEY(workspace_id,page_id,user_id),
 FOREIGN KEY(workspace_id,owner_id,page_id) REFERENCES note_pages(workspace_id,owner_id,id),
 FOREIGN KEY(workspace_id,user_id) REFERENCES memberships, CHECK(user_id<>owner_id)
);
CREATE TABLE note_sharing_events (
 workspace_id uuid NOT NULL, page_id uuid NOT NULL, revision integer NOT NULL, actor_id uuid NOT NULL,
 scope text NOT NULL, project_id uuid, team_id uuid, readers uuid[] NOT NULL, occurred_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(workspace_id,page_id,revision),
 FOREIGN KEY(workspace_id,actor_id,page_id) REFERENCES note_pages(workspace_id,owner_id,id)
);
ALTER TABLE note_sharing ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_sharing FORCE ROW LEVEL SECURITY;
ALTER TABLE note_readers ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_readers FORCE ROW LEVEL SECURITY;
ALTER TABLE note_sharing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE note_sharing_events FORCE ROW LEVEL SECURITY;
CREATE POLICY manage_note_audience ON note_sharing USING(permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND owner_id=app_user_id());
CREATE POLICY manage_note_readers ON note_readers USING(permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND owner_id=app_user_id());
CREATE POLICY log_note_sharing ON note_sharing_events FOR INSERT WITH CHECK(permitted_workspace(workspace_id) AND notes_enabled(workspace_id) AND actor_id=app_user_id());
GRANT SELECT,INSERT,UPDATE(scope,project_id,team_id,revision) ON note_sharing TO dashboard_runtime;
GRANT SELECT,INSERT,DELETE ON note_readers TO dashboard_runtime;
GRANT INSERT ON note_sharing_events TO dashboard_runtime;

-- The view owner projects current content only. Private columns and revisions stay owner-scoped.
CREATE POLICY project_note_content ON note_pages FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY project_note_audience ON note_sharing FOR SELECT TO CURRENT_USER USING(true);
CREATE POLICY project_note_recipients ON note_readers FOR SELECT TO CURRENT_USER USING(true);
CREATE VIEW visible_note_pages WITH (security_barrier=true) AS
SELECT p.workspace_id,p.id,CASE WHEN p.owner_id=app_user_id() THEN p.parent_id END AS parent_id,
 p.title,p.content,p.blocks,p.tags,p.favorite AND p.owner_id=app_user_id() AS favorite,p.archived,p.version,p.updated_at,
 p.owner_id=app_user_id() AS owned
FROM note_pages p LEFT JOIN note_sharing s ON s.workspace_id=p.workspace_id AND s.page_id=p.id
WHERE permitted_workspace(p.workspace_id) AND notes_enabled(p.workspace_id) AND
 (p.owner_id=app_user_id() OR (NOT p.archived AND
 EXISTS(SELECT FROM memberships m JOIN identities i ON i.id=m.user_id WHERE m.workspace_id=p.workspace_id AND m.user_id=p.owner_id AND m.active AND i.enabled)
 AND (s.scope='workspace' OR
 (s.scope='named' AND EXISTS(SELECT FROM note_readers r WHERE r.workspace_id=p.workspace_id AND r.page_id=p.id AND r.user_id=app_user_id())) OR
 (s.scope='project' AND workspace_module_enabled(p.workspace_id,'projects') AND EXISTS(SELECT FROM project_members m WHERE m.workspace_id=p.workspace_id AND m.project_id=s.project_id AND m.user_id=app_user_id())) OR
 (s.scope='team' AND EXISTS(SELECT FROM workspace_team_members m WHERE m.workspace_id=p.workspace_id AND m.team_id=s.team_id AND m.user_id=app_user_id())))));
GRANT SELECT ON visible_note_pages TO dashboard_runtime;
