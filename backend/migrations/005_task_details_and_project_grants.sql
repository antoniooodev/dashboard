GRANT UPDATE (title,project_id,due,priority) ON tasks TO dashboard_runtime;
ALTER TABLE memberships ADD COLUMN may_create_projects boolean NOT NULL DEFAULT false;
-- Preserve the original development fixture's project creation capability.
UPDATE memberships m SET may_create_projects=true
FROM identities i WHERE m.user_id=i.id AND i.issuer='local-development';
CREATE POLICY project_creation_grant ON projects AS RESTRICTIVE FOR INSERT WITH CHECK (
 EXISTS(SELECT 1 FROM memberships m WHERE m.workspace_id=projects.workspace_id
 AND m.user_id=app_user_id() AND m.active AND m.may_create_projects)
);
