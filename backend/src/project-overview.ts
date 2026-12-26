import type { PoolClient } from "pg";

function csvCell(value: unknown) {
  const cell = value == null ? "" : String(value);
  const safe =
    /^[=+@-]/.test(cell.trimStart()) || /^[\t\r\n]/.test(cell)
      ? "'" + cell
      : cell;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export async function readProjectTaskPlan(
  db: PoolClient,
  workspace: string,
  project: string,
) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2",
    [workspace, project],
  );
  if (!rowCount) return null;
  const { rows } = await db.query(
    `SELECT id,title,starts_on,due,
       CASE WHEN completed_at IS NOT NULL THEN 'done' ELSE uncompleted_status END AS status,
       priority,milestone,estimated_minutes
       FROM tasks WHERE workspace_id=$1 AND project_id=$2
       ORDER BY due,starts_on NULLS FIRST,title,id LIMIT 10001`,
    [workspace, project],
  );
  if (rows.length > 10000) return { tooLarge: true } as const;
  const columns = [
    "id",
    "title",
    "starts_on",
    "due",
    "status",
    "priority",
    "milestone",
    "estimated_minutes",
  ];
  return {
    csv:
      "\uFEFF" +
      [
        columns.join(","),
        ...rows.map((row) =>
          columns.map((column) => csvCell(row[column])).join(","),
        ),
        "",
      ].join("\r\n"),
  };
}

const projectTaskLimit = 500;

/**
 * Tasks of one project that the caller can read, including those assigned to
 * other people. Unfinished tasks come first, so the limit drops old ones.
 */
export async function readProjectTasks(
  db: PoolClient,
  workspace: string,
  project: string,
) {
  const {
    rows: [result],
  } = await db.query<{ total: number; items: unknown[] }>(
    `WITH visible AS (
       SELECT t.id,t.title,t.starts_on,t.due,t.priority,t.shared,t.milestone,t.completed_at,i.name AS assignee,
         coalesce(NOT t.shared OR t.assignee_id=app_user_id(),false) AS own,
         CASE WHEN t.completed_at IS NOT NULL THEN 'done' ELSE t.uncompleted_status END AS status
       FROM tasks t LEFT JOIN identities i ON i.id=t.assignee_id
       WHERE t.workspace_id=$1 AND t.project_id=$2
     ), page AS (
       SELECT * FROM visible
       ORDER BY completed_at DESC NULLS FIRST,due,title,id LIMIT $3
     )
     SELECT (SELECT count(*)::int FROM visible) AS total,
       (SELECT coalesce(jsonb_agg(to_jsonb(p)-'completed_at' ORDER BY p.due,p.title,p.id),'[]') FROM page p) AS items
     FROM projects WHERE workspace_id=$1 AND id=$2`,
    [workspace, project, projectTaskLimit],
  );
  return result ?? null;
}

/**
 * Project resources that the caller can see, shared by the overview and the
 * timeline. Parameters: workspace, project, then the Tasks, Notes, Calendar
 * and Storage modules.
 */
export const projectScope = `WITH selected_project AS (
       SELECT workspace_id,id FROM projects WHERE workspace_id=$1 AND id=$2
     ), scoped_tasks AS MATERIALIZED (
       SELECT t.workspace_id,t.id,t.owner_id,t.title,t.completed_at,t.uncompleted_status,t.created_at,t.milestone,
         t.description,t.starts_on,t.due,t.priority,t.estimated_minutes,
         coalesce(NOT t.shared OR t.assignee_id=app_user_id(),false) AS editable
       FROM selected_project p JOIN tasks t ON t.workspace_id=p.workspace_id AND t.project_id=p.id
       WHERE $3::boolean
     ), linked AS MATERIALIZED (
       SELECT DISTINCT l.kind,l.resource_id
       FROM scoped_tasks t JOIN task_links l ON l.workspace_id=t.workspace_id AND l.task_id=t.id
     ), scoped_notes AS MATERIALIZED (
       SELECT n.workspace_id,n.id,n.title,n.updated_at
       FROM visible_note_pages n
       WHERE $4::boolean AND n.workspace_id=$1 AND NOT n.archived AND (
         EXISTS (SELECT 1 FROM visible_project_notes p
           WHERE p.workspace_id=n.workspace_id AND p.project_id=$2 AND p.id=n.id)
         OR EXISTS (SELECT 1 FROM linked l WHERE l.kind='note' AND l.resource_id=n.id)
       )
     ), scoped_events AS MATERIALIZED (
       SELECT e.id,e.title,e.event_day,e.changed_at,e.changed_by,e.cancelled,e.meeting_id
       FROM calendar_entries e
       WHERE $5::boolean AND e.workspace_id=$1 AND (
         e.project_id=$2 OR EXISTS (SELECT 1 FROM linked l WHERE l.kind='event' AND l.resource_id=e.id)
       )
     ), scoped_files AS (
       SELECT a.workspace_id,a.id,a.owner_id,a.reserved_at,a.filename AS title,'/api/v1/workspaces/' || a.workspace_id ||
         CASE WHEN a.task_id IS NOT NULL THEN '/tasks/' || a.task_id || '/attachments/'
           WHEN a.folder_id IS NOT NULL THEN '/storage/folders/' || a.folder_id || '/files/'
           ELSE '/notes/' || a.page_id || '/attachments/'
         END || a.id AS "downloadPath"
       FROM note_attachments a
       WHERE $6::boolean AND a.workspace_id=$1 AND a.ready AND a.trashed_at IS NULL AND (
         EXISTS (SELECT 1 FROM scoped_tasks t WHERE t.id=a.task_id)
         OR EXISTS (SELECT 1 FROM storage_folders f
           WHERE f.workspace_id=a.workspace_id AND f.id=a.folder_id AND (
             (f.scope='project' AND f.project_id=$2)
             OR EXISTS (SELECT 1 FROM linked l WHERE l.kind='file' AND l.resource_id=a.id)
           ))
         OR EXISTS (SELECT 1 FROM visible_note_pages n
           WHERE n.workspace_id=a.workspace_id AND n.id=a.page_id AND NOT n.archived AND (
             EXISTS (SELECT 1 FROM scoped_notes p WHERE p.id=n.id)
             OR EXISTS (SELECT 1 FROM linked l WHERE l.kind='file' AND l.resource_id=a.id)
           ))
       )
`;

export type ProjectModules = {
  tasks: boolean;
  notes: boolean;
  calendar: boolean;
  storage: boolean;
};

export const projectExportLimit = 10000;

export async function readProjectPrerequisites(
  db: PoolClient,
  workspace: string,
  project: string,
  limit: number,
  after: string | null = null,
) {
  const { rows } = await db.query(
    `SELECT p.id,p.name,p.status FROM project_dependencies d JOIN projects p
      ON p.workspace_id=d.workspace_id AND p.id=d.prerequisite_id
      WHERE d.workspace_id=$1 AND d.project_id=$2 AND ($3::uuid IS NULL OR p.id>$3)
      ORDER BY p.id LIMIT $4`,
    [workspace, project, after, limit],
  );
  return rows;
}

export async function readProjectDetails(
  db: PoolClient,
  workspace: string,
  project: string,
) {
  const { rows } = await db.query(
    `SELECT p.id,p.code,p.name,p.category,p.color,p.shape,p.description,p.status,p.starts_on,p.ends_on,
      p.details_version AS version,i.name AS lead_name,coalesce(p.lead_id=app_user_id(),false) AS can_edit,
      CASE WHEN t.id IS NOT NULL THEN json_build_object('id',t.id,'name',t.name) END AS workspace_team
     FROM projects p LEFT JOIN identities i ON i.id=p.lead_id
     LEFT JOIN workspace_teams t ON t.workspace_id=p.workspace_id AND t.id=p.workspace_team_id
     WHERE p.workspace_id=$1 AND p.id=$2`,
    [workspace, project],
  );
  return rows[0] ?? null;
}

export async function readProjectOverview(
  db: PoolClient,
  workspace: string,
  project: string,
  modules: ProjectModules,
  exporting = false,
) {
  const {
    rows: [result],
  } = await db.query(
    `${projectScope}     ), resources AS MATERIALIZED (
       SELECT 'task'::text AS kind,id,title,NULL::date AS day,false AS cancelled,
         jsonb_build_object('kind','task','id',id,'title',title,'editable',editable)
         || CASE WHEN milestone THEN '{"milestone":true}'::jsonb ELSE '{}'::jsonb END AS item,
         CASE WHEN $7::boolean THEN jsonb_build_object(
             'description',description,'starts_on',starts_on,'due',due,'priority',priority,
             'estimated_minutes',estimated_minutes,'status',
             CASE WHEN completed_at IS NOT NULL THEN 'done' ELSE uncompleted_status END
           ) ELSE '{}'::jsonb END AS report_fields
       FROM scoped_tasks
       UNION ALL
       SELECT 'note',id,title,NULL,false,jsonb_build_object('kind','note','id',id,'title',title),
         CASE WHEN $7::boolean THEN jsonb_build_object('updated_at',updated_at) ELSE '{}'::jsonb END
       FROM scoped_notes
       UNION ALL
       SELECT 'event',id,title,event_day,cancelled,
         jsonb_strip_nulls(jsonb_build_object('kind','event','id',id,'title',title,'day',event_day,'meeting_id',meeting_id)),
         CASE WHEN $7::boolean THEN jsonb_build_object('cancelled',cancelled) ELSE '{}'::jsonb END
       FROM scoped_events
       UNION ALL
       SELECT 'file',id,title,NULL,false,
         jsonb_build_object('kind','file','id',id,'title',title,'downloadPath',"downloadPath"),'{}'::jsonb
       FROM scoped_files
     ), resource_count AS (
       SELECT count(*)::int AS total FROM resources WHERE $7::boolean
     ), ranked AS (
       SELECT kind,item || report_fields AS item,
         row_number() OVER (PARTITION BY kind ORDER BY day,title,id) AS position
       FROM resources WHERE NOT cancelled OR $7::boolean
     ), activity AS (
       SELECT 'task_created'::text AS kind,t.created_at AS at,'task'::text AS target,t.id,t.id::text AS change
       FROM scoped_tasks t
       UNION ALL
       SELECT 'task_status',h.changed_at,'task',t.id,t.id || ':' || h.task_version
       FROM scoped_tasks t JOIN task_status_history h ON h.workspace_id=t.workspace_id AND h.task_id=t.id
       UNION ALL
       SELECT 'task_assignment',a.occurred_at,'task',t.id,t.id || ':' || a.version
       FROM scoped_tasks t JOIN assignment_events a ON a.workspace_id=t.workspace_id AND a.task_id=t.id
       UNION ALL
       SELECT 'task_comment',c.created_at,'task',t.id,c.id::text
       FROM scoped_tasks t JOIN task_comments c ON c.workspace_id=t.workspace_id AND c.task_id=t.id
       UNION ALL
       SELECT 'note_updated',updated_at,'note',id,id::text FROM scoped_notes
       UNION ALL
       SELECT CASE WHEN cancelled THEN 'event_cancelled' ELSE 'event_updated' END,
         changed_at,'event',id,id::text FROM scoped_events WHERE changed_at IS NOT NULL
     ), recent AS (
       SELECT a.kind,a.at AS "occurredAt",a.kind || ':' || a.change AS id,r.item AS resource
       FROM activity a JOIN resources r ON r.kind=a.target AND r.id=a.id
       ORDER BY a.at DESC,a.kind,a.change LIMIT 10
     ), metrics AS (
       SELECT count(*) FILTER (WHERE completed_at IS NOT NULL)::int AS completed,
         count(*) FILTER (WHERE completed_at IS NOT NULL OR uncompleted_status<>'cancelled')::int AS total
       FROM scoped_tasks
     )
     SELECT
       (SELECT jsonb_build_object('completed',completed,'total',total,
         'percentage',coalesce(round(completed*100.0/nullif(total,0)),0)) FROM metrics) AS progress,
       (SELECT coalesce(jsonb_object_agg(g.kind,g.items),'{}') FROM (
         SELECT kind,jsonb_agg(item ORDER BY position) AS items FROM ranked
         WHERE position <= $8 AND (SELECT total FROM resource_count) <= $8
         GROUP BY kind
       ) g) AS resources,
       (SELECT total FROM resource_count) AS "resourceCount",
       (SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r."occurredAt" DESC,r.kind,r.id),'[]') FROM recent r) AS activity
     FROM selected_project`,
    [
      workspace,
      project,
      modules.tasks,
      modules.notes,
      modules.calendar,
      modules.storage,
      exporting,
      exporting ? projectExportLimit : 20,
    ],
  );

  if (!result) return null;
  return {
    progress: result.progress,
    resources: {
      tasks: result.resources.task ?? [],
      notes: result.resources.note ?? [],
      events: result.resources.event ?? [],
      files: result.resources.file ?? [],
    },
    activity: result.activity,
    ...(exporting && { resourceCount: Number(result.resourceCount) }),
  };
}
