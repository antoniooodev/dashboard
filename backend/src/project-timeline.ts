import { BadRequestException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { projectScope, type ProjectModules } from "./project-overview.js";

const pageSize = 40;

type Cursor = { at: string; id: string };

/** Reads the position returned as `next` by the previous page. */
export function timelineCursor(value: unknown): Cursor | null {
  if (value === undefined) return null;
  const [, at, id] =
    (typeof value === "string" &&
      /^(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)~([a-z_]+:[0-9a-f:-]{36,60})$/.exec(
        value,
      )) ||
    [];
  if (!at || !id || Number.isNaN(Date.parse(at)))
    throw new BadRequestException("Invalid timeline position");
  return { at, id };
}

/**
 * Lists what happened in a project, newest first. Each entry follows the
 * access rule of the module that owns it, so two readers can see different
 * timelines of the same project.
 */
export async function readProjectTimeline(
  db: PoolClient,
  workspace: string,
  project: string,
  modules: ProjectModules & {
    chat: boolean;
    finance: boolean;
    meetings: boolean;
  },
  sessionDigest: string,
  cursor: Cursor | null,
) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2",
    [workspace, project],
  );
  if (!rowCount) return null;
  const sources = [
    `SELECT 'task_created' AS kind,'task_created:' || t.id AS id,t.created_at AS at,t.owner_id AS actor_id,NULL::text AS actor,
       jsonb_build_object('kind','task','id',t.id,'title',t.title) AS resource,'{}'::jsonb AS detail
     FROM scoped_tasks t`,
    `SELECT 'task_status','task_status:' || t.id || ':' || h.task_version,h.changed_at,h.actor_id,NULL,
       jsonb_build_object('kind','task','id',t.id,'title',t.title),jsonb_build_object('from',h.previous_status,'to',h.status)
     FROM scoped_tasks t JOIN task_status_history h ON h.workspace_id=t.workspace_id AND h.task_id=t.id`,
    `SELECT 'task_assignment','task_assignment:' || t.id || ':' || a.version,a.occurred_at,a.actor_id,NULL,
       jsonb_build_object('kind','task','id',t.id,'title',t.title),jsonb_build_object('assignee',i.name)
     FROM scoped_tasks t JOIN assignment_events a ON a.workspace_id=t.workspace_id AND a.task_id=t.id
     LEFT JOIN identities i ON i.id=a.assignee_id`,
    `SELECT 'task_comment','task_comment:' || c.id,c.created_at,c.author_id,NULL,
       jsonb_build_object('kind','task','id',t.id,'title',t.title),
       jsonb_build_object('excerpt',CASE WHEN char_length(c.body)>160 THEN left(c.body,159) || '…' ELSE c.body END)
     FROM scoped_tasks t JOIN task_comments c ON c.workspace_id=t.workspace_id AND c.task_id=t.id`,
    `SELECT 'note_updated','note_updated:' || id,updated_at,NULL::uuid,NULL,
       jsonb_build_object('kind','note','id',id,'title',title),'{}'
     FROM scoped_notes`,
    `SELECT 'event_created','event_created:' || e.id,c.created_at,c.organizer_id,NULL,
       jsonb_strip_nulls(jsonb_build_object('kind','event','id',e.id,'title',e.title,'meeting_id',e.meeting_id)),'{}'
     FROM scoped_events e JOIN calendar_events c ON c.workspace_id=$1 AND c.id=e.id WHERE c.created_at IS NOT NULL`,
    `SELECT CASE WHEN e.cancelled THEN 'event_cancelled' ELSE 'event_updated' END,'event_updated:' || e.id,e.changed_at,e.changed_by,NULL,
       jsonb_strip_nulls(jsonb_build_object('kind','event','id',e.id,'title',e.title,'meeting_id',e.meeting_id)),
       jsonb_build_object('day',e.event_day)
     FROM scoped_events e WHERE e.changed_at IS NOT NULL`,
    `SELECT 'file_added','file_added:' || f.id,f.reserved_at,f.owner_id,NULL,
       jsonb_build_object('kind','file','id',f.id,'title',f.title,'downloadPath',f."downloadPath"),'{}'
     FROM scoped_files f`,
    // Replacing a file archives the earlier copy under the person who replaced it.
    `SELECT 'file_version','file_version:' || v.id,v.trashed_at,v.owner_id,NULL,
       jsonb_build_object('kind','file','id',f.id,'title',f.title,'downloadPath',f."downloadPath"),
       jsonb_build_object('version',v.version_number+1)
     FROM scoped_files f JOIN note_attachments v
       ON v.workspace_id=f.workspace_id AND v.version_of=f.id AND v.ready AND NOT v.purging`,
    ...(modules.chat
      ? [
          `SELECT 'message',m.id,m.at,NULL,m.actor,
             jsonb_build_object('kind','message','id',m.thread_id,'seq',m.seq),jsonb_build_object('excerpt',m.excerpt)
           FROM project_message_entries($1,$2,$7,$8,$9) m`,
        ]
      : []),
    ...(modules.finance
      ? [
          `SELECT 'claim',c.id,c.at,NULL,c.actor,
             jsonb_build_object('kind','claim','id',c.claim_id,'title',c.title),
             jsonb_build_object('status',c.status,'amount',c.amount,'currency',c.currency)
           FROM project_claim_entries($1,$2,$10,$7,$8,$9) c`,
        ]
      : []),
    ...(modules.meetings
      ? [
          `SELECT 'meeting_minutes',m.id,m.at,NULL,NULL,
             jsonb_build_object('kind','meeting','id',m.meeting_id,'title',m.title),
             jsonb_build_object('decided',m.decided,'actions',m.actions)
           FROM project_minutes_entries($1,$2) m`,
        ]
      : []),
  ];
  const { rows } = await db.query<{
    id: string;
    at: string;
    kind: string;
    actor: string | null;
    resource: Record<string, unknown>;
    detail: Record<string, unknown>;
  }>(
    `${projectScope}     ), entries AS (
       ${sources.join("\n UNION ALL ")}
     ), page AS (
       SELECT * FROM entries
       WHERE $7::timestamptz IS NULL OR (at,id COLLATE "C")<($7,$8::text COLLATE "C")
       ORDER BY at DESC,id COLLATE "C" DESC LIMIT $9::integer
     )
     SELECT p.id,p.kind,to_char(p.at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
       coalesce(p.actor,i.name) AS actor,p.resource,p.detail
     FROM page p LEFT JOIN identities i ON i.id=p.actor_id
     -- Types $10, which no other clause uses while Finance is off.
     WHERE $10::text IS NOT NULL
     ORDER BY p.at DESC,p.id COLLATE "C" DESC`,
    [
      workspace,
      project,
      modules.tasks,
      modules.notes,
      modules.calendar,
      modules.storage,
      cursor?.at ?? null,
      cursor?.id ?? null,
      pageSize + 1,
      sessionDigest,
    ],
  );
  const items = rows.slice(0, pageSize);
  const last = items.at(-1);
  return {
    items,
    next: rows.length > pageSize && last ? `${last.at}~${last.id}` : null,
  };
}
