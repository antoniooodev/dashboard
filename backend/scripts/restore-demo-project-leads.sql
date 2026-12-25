-- The original demo inserted the workspace, identity and four projects in one transaction.
-- Use this provenance only in the embedded development database. Skip ambiguous matches.
WITH candidates AS (
  SELECT p.workspace_id, p.id, i.id AS user_id
  FROM projects p
  JOIN workspaces w ON w.id = p.workspace_id AND w.xmin = p.xmin
  JOIN memberships m ON m.workspace_id = w.id
  JOIN identities i ON i.id = m.user_id AND i.xmin = p.xmin
  WHERE p.lead_id IS NULL AND w.active AND w.name = 'Studio Atlas'
    AND p.xmin NOT IN ('0'::xid, '1'::xid, '2'::xid) AND age(p.xmin) BETWEEN 0 AND 100000000
    AND i.enabled AND i.issuer = 'local-development' AND m.active AND m.may_create_projects
    AND (p.name, p.category, p.color) IN (
      ('Design system','Design','violet'), ('Portale clienti','Prodotto','blue'),
      ('Piano editoriale','Marketing','amber'), ('Operations hub','Operations','teal')
    )
    AND EXISTS (SELECT FROM tasks t WHERE t.workspace_id = p.workspace_id
      AND t.project_id = p.id AND t.owner_id = i.id)
    AND NOT EXISTS (SELECT FROM project_members pm WHERE pm.workspace_id = p.workspace_id
      AND pm.project_id = p.id)
    AND NOT EXISTS (SELECT FROM create_requests r WHERE r.workspace_id = p.workspace_id
      AND r.operation = 'project' AND r.resource_id = p.id)
), verified AS (
  SELECT workspace_id, id, (array_agg(user_id))[1] AS lead_id
  FROM candidates GROUP BY workspace_id, id HAVING count(*) = 1
)
UPDATE projects p SET lead_id = v.lead_id FROM verified v
WHERE p.workspace_id = v.workspace_id AND p.id = v.id AND p.lead_id IS NULL;
