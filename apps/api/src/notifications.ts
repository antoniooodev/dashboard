import {
  BadRequestException,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { currentUser, inWorkspace, transaction } from "./database.js";
import { session } from "./identity.js";

function inboxCursor(value: unknown) {
  if (value === undefined) return [null, null];
  if (typeof value !== "string") throw new BadRequestException();
  const [source, id, extra] = value.split(":");
  if (
    (source !== "calendar" &&
      source !== "assignment" &&
      source !== "deadline") ||
    !id ||
    !uuid.test(id) ||
    extra !== undefined
  )
    throw new BadRequestException();
  return [source, id];
}

@Controller("me/notifications")
export class NotificationsController {
  @Get() list(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Query("before") before: unknown,
  ) {
    const [source, id] = inboxCursor(before);
    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user) => {
        const { rows } = await db.query(
          `WITH visible AS NOT MATERIALIZED (
          SELECT 'calendar'::text AS source,n.id,n.event_id AS resource_id,e.title,e.event_day,
            n.kind,n.occurred_at,n.revision<=e.read_revision AS is_read,NULL::date AS due
          FROM calendar_notices n JOIN calendar_entries e ON e.workspace_id=n.workspace_id AND e.id=n.event_id
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'assignment',n.notice_id,n.task_id,n.title,NULL::date,'assigned',n.occurred_at,
            r.notice_id IS NOT NULL,NULL::date
          FROM visible_assignment_notices n
          LEFT JOIN assignment_notice_reads r ON r.workspace_id=n.workspace_id AND r.notice_id=n.notice_id AND r.user_id=$2
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'deadline',n.notice_id,n.task_id,n.title,NULL::date,n.kind,n.occurred_at,r.notice_id IS NOT NULL,n.due
          FROM visible_task_deadline_notices n
          LEFT JOIN task_deadline_reads r ON r.workspace_id=n.workspace_id AND r.notice_id=n.notice_id
            AND r.task_id=n.task_id AND r.user_id=$2
          WHERE n.workspace_id=$1
        ), anchor AS (
          SELECT coalesce(occurred_at,'-infinity') AS sort_at,source,id FROM visible WHERE source=$3 AND id=$4
        )
        SELECT * FROM visible v
        WHERE $4::uuid IS NULL OR (coalesce(v.occurred_at,'-infinity'),v.source,v.id)<(SELECT sort_at,source,id FROM anchor)
        ORDER BY coalesce(v.occurred_at,'-infinity') DESC,v.source DESC,v.id DESC LIMIT 31`,
          [workspace, user, source, id],
        );
        const items = rows.slice(0, 30);
        return {
          items,
          next: rows.length > 30 ? items[29].source + ":" + items[29].id : null,
        };
      },
    );
  }

  @Put("assignment/:id/read")
  @HttpCode(204)
  readAssignment(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const { rowCount } = await db.query(
        `WITH notice AS (
           SELECT notice_id FROM visible_assignment_notices WHERE workspace_id=$1 AND notice_id=$2
         ), inserted AS (
           INSERT INTO assignment_notice_reads(workspace_id,notice_id,user_id)
           SELECT $1,notice_id,$3 FROM notice ON CONFLICT DO NOTHING
         )
         SELECT 1 FROM notice`,
        [workspace, id, user],
      );
      if (!rowCount) throw new NotFoundException();
    });
  }

  @Put("deadline/:id/read")
  @HttpCode(204)
  readDeadline(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const { rowCount } = await db.query(
        `WITH notice AS (
           SELECT task_id,notice_id FROM visible_task_deadline_notices WHERE workspace_id=$1 AND notice_id=$2
         ), inserted AS (
           INSERT INTO task_deadline_reads(workspace_id,task_id,notice_id,user_id)
           SELECT $1,task_id,notice_id,$3 FROM notice ON CONFLICT DO NOTHING
         )
         SELECT 1 FROM notice`,
        [workspace, id, user],
      );
      if (!rowCount) throw new NotFoundException();
    });
  }

  @Get("security") security(
    @Req() req: Request,
    @Query("before", new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      const { rows } = await db.query(
        `SELECT 'security' AS source,e.notice_id AS id,e.kind,e.occurred_at,r.notice_id IS NOT NULL AS is_read
         FROM account_events e
         LEFT JOIN account_notice_reads r ON r.user_id=e.user_id AND r.notice_id=e.notice_id
         WHERE e.user_id=$1 AND ($2::uuid IS NULL OR (e.occurred_at,e.id)<(
           SELECT occurred_at,id FROM account_events WHERE user_id=$1 AND notice_id=$2
         ))
         ORDER BY e.occurred_at DESC,e.id DESC LIMIT 31`,
        [user.id, before ?? null],
      );
      return { items: rows.slice(0, 30), next: rows[30] ? rows[29].id : null };
    });
  }

  @Put("security/:id/read")
  @HttpCode(204)
  readSecurity(@Req() req: Request, @Param("id", ParseUUIDPipe) id: string) {
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      const { rowCount } = await db.query(
        `WITH notice AS (
           SELECT notice_id FROM account_events WHERE user_id=$1 AND notice_id=$2
         ), inserted AS (
           INSERT INTO account_notice_reads(user_id,notice_id)
           SELECT $1,notice_id FROM notice ON CONFLICT DO NOTHING
         )
         SELECT 1 FROM notice`,
        [user.id, id],
      );
      if (!rowCount) throw new NotFoundException();
    });
  }
}
