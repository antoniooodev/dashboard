-- How each person arranges the board: places, colors, folded branches,
-- templates and the trees that are only theirs. Tasks keep their own tables.
CREATE TABLE board_layouts (
  workspace_id uuid NOT NULL,
  user_id uuid NOT NULL,
  content jsonb NOT NULL CHECK (jsonb_typeof(content)='object' AND octet_length(content::text)<=1000000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision>0),
  PRIMARY KEY(workspace_id,user_id),
  FOREIGN KEY(workspace_id,user_id) REFERENCES memberships ON DELETE CASCADE
);
ALTER TABLE board_layouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE board_layouts FORCE ROW LEVEL SECURITY;
CREATE POLICY own_board_layouts ON board_layouts TO dashboard_runtime
  USING (user_id=app_user_id() AND permitted_workspace(workspace_id));
GRANT SELECT,INSERT,UPDATE(content,revision) ON board_layouts TO dashboard_runtime;
