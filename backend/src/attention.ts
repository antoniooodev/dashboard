import { Controller, Get, Param, ParseUUIDPipe, Req } from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";

const pageSize = 50;
const none = { total: 0, items: [] as unknown[] };

/** Everything in the workspace that waits for the caller's own decision. */
@Controller("workspaces/:workspace/attention")
export class AttentionController {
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
        async function page(sql: string, values: unknown[]) {
          const { rows } = await db.query<{ total: number; item: unknown }>(
            sql,
            values,
          );
          return {
            total: rows[0]?.total ?? 0,
            items: rows.map(({ item }) => item),
          };
        }
        // The personal calendar notice preference also hides invitations here,
        // as it does in the overview.
        const invitations = modules.calendar
          ? await page(
              `SELECT count(*) OVER()::int AS total,jsonb_build_object(
                 'id',id,'title',title,'project_id',project_id,'event_day',event_day,'last_day',last_day,
                 'starts_at',starts_at,'ends_at',ends_at,'time_zone',time_zone,'meeting_id',meeting_id,
                 'version',rsvp_version) AS item
               FROM calendar_entries
               WHERE workspace_id=$1 AND calendar_notices_enabled() AND NOT cancelled AND response='pending'
                 AND (ends_at>now() OR (ends_at IS NULL AND last_day>=current_date))
               ORDER BY event_day,starts_at NULLS FIRST,title,id LIMIT $2`,
              [workspace, pageSize],
            )
          : none;
        // Row policies return other people's entries only to the current
        // manager of the project that received them for review.
        const workLogs = modules.tasks
          ? await page(
              `SELECT count(*) OVER()::int AS total,jsonb_build_object(
                 'id',l.id,'task_id',t.id,'task_title',t.title,'project_id',t.project_id,
                 'worked_on',l.worked_on,'minutes',l.minutes,'author',i.name) AS item
               FROM task_work_logs l
               JOIN tasks t ON (t.workspace_id,t.id)=(l.workspace_id,l.task_id)
               LEFT JOIN identities i ON i.id=l.author_id AND active_workspace_member(l.author_id,l.workspace_id)
               WHERE l.workspace_id=$1 AND l.author_id<>$2 AND l.decision IS NULL
                 AND l.review_project_id=t.project_id AND t.shared AND project_manager(t.workspace_id,t.project_id)
               ORDER BY l.created_at,l.id LIMIT $3`,
              [workspace, user, pageSize],
            )
          : none;
        const claims = modules.finance
          ? (
              await db.query<{ value: typeof none }>(
                "SELECT finance_claims_awaiting($1,$2,$3) AS value",
                [workspace, digest(token), pageSize],
              )
            ).rows[0]!.value
          : none;
        // Only managers of the warehouse decide what a count changes.
        const counts = modules.warehouse
          ? await page(
              `SELECT count(*) OVER()::int AS total,jsonb_build_object(
                 'id',c.id,'shelf',c.shelf,'rack',EXISTS(SELECT FROM stock_places p
                   WHERE (p.workspace_id,p.shelf)=($1,c.shelf) AND p.code<>p.shelf),'author',stock_person($1,c.created_by)->>'name','lines',
                 (SELECT count(*) FROM stock_count_lines l
                   WHERE (l.workspace_id,l.count_id)=(c.workspace_id,c.id) AND l.counted<>l.expected)) AS item
               FROM stock_counts c
               WHERE c.workspace_id=$1 AND c.status='review' AND stock_level($1)='manage'
               ORDER BY c.created_at,c.id LIMIT $2`,
              [workspace, pageSize],
            )
          : none;
        const transfers = modules.storage
          ? await page(
              `SELECT count(*) OVER()::int AS total,jsonb_build_object(
                 'id',t.id,'sender',i.name,'message',t.message,'items',t.items) AS item
               FROM file_transfers t JOIN identities i ON i.id=t.sender_id
               WHERE t.workspace_id=$1 AND t.recipient_id=$2 AND t.status='sent'
               ORDER BY t.sent_at,t.id LIMIT $3`,
              [workspace, user, pageSize],
            )
          : none;
        return {
          total:
            invitations.total +
            workLogs.total +
            claims.total +
            counts.total +
            transfers.total,
          transfers,
          invitations,
          work_logs: workLogs,
          claims,
          counts,
        };
      },
    );
  }
}
