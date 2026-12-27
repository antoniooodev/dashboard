import {
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

/** What the menu says about the day of the caller, read often and kept small. */
@Controller("workspaces/:workspace/signals")
export class SignalsController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user, modules) => {
        // Nothing is new on the first day, however many tasks there are.
        if (modules.tasks)
          await db.query(
            "INSERT INTO task_visits(workspace_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING",
            [workspace, user],
          );
        const tasks = modules.tasks
          ? (
              await db.query(
                `SELECT count(*) FILTER (WHERE completed_at IS NULL AND uncompleted_status IN ('backlog','todo'))::int AS waiting,
                   count(*) FILTER (WHERE completed_at IS NULL AND uncompleted_status IN ('in_progress','in_review'))::int AS started,
                   count(completed_at)::int AS done,
                   count(*) FILTER (WHERE completed_at IS NULL AND uncompleted_status<>'cancelled'
                     AND greatest(t.created_at,n.occurred_at)>v.seen_at)::int AS new
                 FROM tasks t JOIN task_visits v ON (v.workspace_id,v.user_id)=(t.workspace_id,$2)
                 LEFT JOIN LATERAL (SELECT max(occurred_at) AS occurred_at FROM visible_assignment_notices a
                   WHERE (a.workspace_id,a.task_id)=(t.workspace_id,t.id)) n ON true
                 WHERE t.workspace_id=$1 AND (NOT t.shared OR t.assignee_id=$2)`,
                [workspace, user],
              )
            ).rows[0]
          : null;
        const meeting = modules.calendar
          ? ((
              await db.query(
                `SELECT id,title,starts_at,ends_at FROM calendar_entries
                 WHERE workspace_id=$1 AND meeting_id IS NOT NULL AND NOT cancelled AND response IS DISTINCT FROM 'declined'
                   AND ends_at>now() AND starts_at<current_date+1 ORDER BY starts_at,id LIMIT 1`,
                [workspace],
              )
            ).rows[0] ?? null)
          : null;
        return { tasks, meeting };
      },
      { recordActivity: false },
    );
  }

  @Put("tasks")
  @HttpCode(204)
  async seen(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    await inWorkspace(session(req), workspace, "tasks", (db, user) =>
      db.query(
        `INSERT INTO task_visits(workspace_id,user_id) VALUES($1,$2)
         ON CONFLICT(workspace_id,user_id) DO UPDATE SET seen_at=excluded.seen_at`,
        [workspace, user],
      ),
    );
  }
}
