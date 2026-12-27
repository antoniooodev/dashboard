import { Controller, Get, Param, ParseUUIDPipe, Req } from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

export const boardLimit = 600;
/** The task sheet lists the rest. */
const materialLimit = 6;

/**
 * Tasks of every project that the caller can read, with what each one gathers.
 * Unfinished tasks come first, so the limit drops old ones. The policies of
 * tasks, attachments, linked items and relationships decide what is visible,
 * each on its own.
 */
export async function readBoard(
  db: PoolClient,
  workspace: string,
  modules: { storage: boolean },
) {
  const { rows } = await db.query(
    `WITH visible AS MATERIALIZED (
       SELECT t.*,i.name AS assignee FROM tasks t LEFT JOIN identities i ON i.id=t.assignee_id
       WHERE t.workspace_id=$1
       ORDER BY t.completed_at DESC NULLS FIRST,t.due,t.id LIMIT $2
     ), files AS (
       SELECT a.task_id,count(*)::int AS total,
         (jsonb_agg(jsonb_build_object('id',a.id,'title',a.filename) ORDER BY a.reserved_at DESC,a.id)) AS items
       FROM note_attachments a JOIN visible v ON v.id=a.task_id
       WHERE $3::boolean AND a.workspace_id=$1 AND a.ready AND a.trashed_at IS NULL
       GROUP BY a.task_id
     ), links AS (
       SELECT l.task_id,count(*)::int AS total,
         jsonb_agg(jsonb_build_object('kind',r.kind,'id',r.id,'title',r.title,'folder_id',r.folder_id,'page_id',r.page_id) ORDER BY l.id) AS items
       FROM task_links l JOIN visible v ON v.id=l.task_id
       JOIN visible_task_link_targets r ON r.workspace_id=l.workspace_id AND r.kind=l.kind AND r.id=l.resource_id
       WHERE l.workspace_id=$1 AND (r.kind<>'file' OR $3::boolean)
       GROUP BY l.task_id
     ), comments AS (
       SELECT c.task_id,count(*)::int AS total FROM task_comments c JOIN visible v ON v.id=c.task_id
       WHERE c.workspace_id=$1 GROUP BY c.task_id
     )
     SELECT v.id,v.project_id,v.title,v.due,v.starts_on,v.priority,v.milestone,v.version,v.shared,v.assignee,v.tags,v.estimated_minutes,
       CASE WHEN v.completed_at IS NOT NULL THEN 'done' ELSE v.uncompleted_status END AS status,
       coalesce(NOT v.shared OR v.assignee_id=app_user_id(),false) AS own,
       (SELECT jsonb_build_object('total',count(*),'checked',count(*) FILTER (WHERE (step->>'checked')::boolean))
         FROM jsonb_array_elements(v.checklist) step) AS checklist,
       coalesce(f.total,0)+coalesce(l.total,0) AS materials,
       coalesce(f.items,'[]') AS files,coalesce(l.items,'[]') AS links,
       coalesce(c.total,0) AS comments
     FROM visible v LEFT JOIN files f ON f.task_id=v.id LEFT JOIN links l ON l.task_id=v.id LEFT JOIN comments c ON c.task_id=v.id
     ORDER BY v.completed_at DESC NULLS FIRST,v.due,v.id`,
    [workspace, boardLimit + 1, modules.storage],
  );
  const tasks = rows.slice(0, boardLimit).map(({ files, links, ...task }) => ({
    ...task,
    files: files.slice(0, materialLimit),
    links: links.slice(0, materialLimit),
  }));
  const { rows: relations } = await db.query(
    `SELECT id,kind,task_id,target_id FROM task_relationships
     WHERE workspace_id=$1 AND task_id=ANY($2::uuid[]) AND target_id=ANY($2::uuid[]) ORDER BY id`,
    [workspace, tasks.map(({ id }) => id)],
  );
  return { tasks, relations, complete: rows.length <= boardLimit };
}

@Controller("workspaces/:workspace/board")
export class TaskBoardController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      (db, _user, modules) => readBoard(db, workspace, modules),
      { recordActivity: false },
    );
  }
}
