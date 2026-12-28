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
import type { PoolClient } from "pg";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { readSnapshot } from "./warehouse.js";

/** Articles that ran out, that are below their minimum, and that will arrive. */
async function stockSignal(db: PoolClient, workspace: string) {
  const { numbers } = await readSnapshot({ db, workspace });
  const signal = { out: 0, low: 0, coming: 0 };
  for (const { minimum, free, coming } of numbers) {
    if (coming > 0) signal.coming++;
    // What is on order needs nobody.
    else if (minimum > 0 && free <= 0) signal.out++;
    else if (free < minimum) signal.low++;
  }
  return signal;
}

/** What the menu says about the day of the caller, read often and kept small. */
@Controller("workspaces/:workspace/signals")
export class SignalsController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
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
        const events = modules.calendar
          ? (
              await db.query(
                `SELECT count(*)::int AS today,
                   (SELECT jsonb_build_object('title',n.title,'starts_at',n.starts_at) FROM calendar_entries n
                    WHERE n.workspace_id=$1 AND NOT n.cancelled AND n.response IS DISTINCT FROM 'declined'
                      AND n.starts_at>now() AND n.starts_at<current_date+1 ORDER BY n.starts_at,n.id LIMIT 1) AS next
                 FROM calendar_entries e
                 WHERE e.workspace_id=$1 AND NOT e.cancelled AND e.response IS DISTINCT FROM 'declined'
                   AND e.event_day<=current_date AND e.last_day>=current_date AND (e.ends_at IS NULL OR e.ends_at>now())`,
                [workspace],
              )
            ).rows[0]
          : null;
        const transfers = modules.storage
          ? (
              await db.query(
                `SELECT count(*) FILTER (WHERE recipient_id=$2)::int AS received,
                   count(*) FILTER (WHERE sender_id=$2)::int AS sent
                 FROM file_transfers WHERE workspace_id=$1 AND status='sent'`,
                [workspace, user],
              )
            ).rows[0]
          : null;
        // The reader sees the state of their own claims only.
        const expenses = modules.finance
          ? (
              await db.query(
                `SELECT (finance_claims_awaiting($1,$2,1)->>'total')::int AS decide,
                   (SELECT count(c.draft_id) FROM finance_expense_claims c
                    WHERE c.workspace_id=$1 AND c.status='submitted')::int AS waiting`,
                [workspace, digest(token)],
              )
            ).rows[0]
          : null;
        // The tasks of this week show how far the reader has come.
        const week = modules.tasks
          ? (
              await db.query(
                `SELECT count(*)::int AS planned,count(completed_at)::int AS done FROM tasks
                 WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) AND uncompleted_status<>'cancelled'
                   AND due BETWEEN date_trunc('week',current_date)::date AND date_trunc('week',current_date)::date+6`,
                [workspace, user],
              )
            ).rows[0]
          : null;
        return {
          tasks,
          meeting,
          events,
          transfers,
          expenses,
          week,
          stock: modules.warehouse ? await stockSignal(db, workspace) : null,
        };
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
