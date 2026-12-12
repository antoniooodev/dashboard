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
import {
  chatConfigured,
  currentUser,
  digest,
  inWorkspace,
  transaction,
} from "./database.js";
import { session } from "./identity.js";

function isInboxSource(value: unknown) {
  return (
    value === "calendar" ||
    value === "assignment" ||
    value === "deadline" ||
    value === "finance" ||
    value === "storage" ||
    value === "chat" ||
    value === "notes"
  );
}

function inboxCursor(value: unknown) {
  if (value === undefined) return [null, null];
  if (typeof value !== "string") throw new BadRequestException();
  const [source, id, extra] = value.split(":");
  if (!isInboxSource(source) || !id || !uuid.test(id) || extra !== undefined)
    throw new BadRequestException();
  return [source, id];
}

function unreadOnly(status: unknown) {
  if (status === undefined || status === "all") return false;
  if (status === "unread") return true;
  throw new BadRequestException("Invalid notification status");
}

@Controller("me/notifications")
export class NotificationsController {
  @Get() list(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Query("before") before: unknown,
    @Query("status") status: unknown,
    @Query("source") sourceFilter: unknown,
  ) {
    const [source, id] = inboxCursor(before);
    const unread = unreadOnly(status);
    const token = session(req);
    const filter = sourceFilter === "all" ? undefined : sourceFilter;
    if (filter !== undefined) {
      if (!isInboxSource(filter))
        throw new BadRequestException("Invalid notification source");
      if (source !== null && source !== filter)
        throw new BadRequestException(
          "Cursor does not match notification source",
        );
    }
    return inWorkspace(token, workspace, "overview", async (db, user) => {
      // Resolve the cursor under live visibility even if it was just acknowledged.
      const { rows } = await db.query(
        `WITH visible AS NOT MATERIALIZED (
          SELECT 'calendar'::text AS source,n.id,n.event_id AS resource_id,e.title,e.event_day,
            CASE WHEN n.revision=e.invited_revision THEN 'invitation' ELSE n.kind END AS kind,
            n.occurred_at,n.revision<=e.read_revision AS is_read,NULL::date AS due,NULL::integer AS message_sequence
          FROM calendar_notices n JOIN calendar_entries e ON e.workspace_id=n.workspace_id AND e.id=n.event_id
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'assignment',n.notice_id,n.task_id,n.title,NULL::date,'assigned',n.occurred_at,
            r.notice_id IS NOT NULL,NULL::date,NULL::integer
          FROM visible_assignment_notices n
          LEFT JOIN assignment_notice_reads r ON r.workspace_id=n.workspace_id AND r.notice_id=n.notice_id AND r.user_id=$2
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'deadline',n.notice_id,n.task_id,n.title,NULL::date,n.kind,n.occurred_at,r.notice_id IS NOT NULL,n.due,NULL::integer
          FROM visible_task_deadline_notices n
          LEFT JOIN task_deadline_reads r ON r.workspace_id=n.workspace_id AND r.notice_id=n.notice_id
            AND r.task_id=n.task_id AND r.user_id=$2
          WHERE n.workspace_id=$1
          UNION ALL
          SELECT 'finance',n.id,n.claim_id,'Richiesta di rimborso',NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,NULL::integer
          FROM visible_finance_notices($1,$7) n WHERE $6::text IS NULL OR $6='finance'
          UNION ALL
          SELECT 'storage',n.id,$1,'Spazio del workspace',NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,NULL::integer
          FROM visible_storage_quota_notices($1) n WHERE $6::text IS NULL OR $6='storage'
          UNION ALL
          SELECT 'chat',n.id,n.thread_id,n.title,NULL::date,n.kind,n.occurred_at,n.is_read,NULL::date,n.message_sequence
          FROM visible_workspace_chat_notices($1) n WHERE $8::boolean AND ($6::text IS NULL OR $6='chat')
          UNION ALL
          SELECT 'notes',n.id,n.page_id,p.title,NULL::date,'note_mention',n.occurred_at,n.read_at IS NOT NULL,NULL::date,NULL::integer
          FROM note_comment_mentions n JOIN visible_note_pages p ON (p.workspace_id,p.id)=(n.workspace_id,n.page_id)
          WHERE n.workspace_id=$1 AND ($6::text IS NULL OR $6='notes')
        ), anchor AS (
          SELECT coalesce(occurred_at,'-infinity') AS sort_at,source,id FROM visible WHERE source=$3 AND id=$4
        )
        SELECT * FROM visible v
        WHERE (NOT $5::boolean OR NOT v.is_read)
          AND ($6::text IS NULL OR v.source=$6)
          AND ($4::uuid IS NULL OR (coalesce(v.occurred_at,'-infinity'),v.source,v.id)<(SELECT sort_at,source,id FROM anchor))
        ORDER BY coalesce(v.occurred_at,'-infinity') DESC,v.source DESC,v.id DESC LIMIT 31`,
        [
          workspace,
          user,
          source,
          id,
          unread,
          filter ?? null,
          digest(token),
          chatConfigured,
        ],
      );
      const items = rows
        .slice(0, 30)
        .map(({ message_sequence, ...item }) =>
          message_sequence == null ? item : { ...item, message_sequence },
        );
      return {
        items,
        next: rows.length > 30 ? items[29].source + ":" + items[29].id : null,
      };
    });
  }

  @Put("finance/:id/read")
  @HttpCode(204)
  readFinance(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const token = session(req);
    return inWorkspace(token, workspace, "finance", async (db) => {
      const {
        rows: [{ acknowledged }],
      } = await db.query<{ acknowledged: boolean }>(
        "SELECT acknowledge_finance_notice($1,$2,$3) AS acknowledged",
        [workspace, id, digest(token)],
      );
      if (!acknowledged) throw new NotFoundException();
    });
  }

  @Put("storage/:id/read")
  @HttpCode(204)
  readStorageQuota(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "storage", async (db) => {
      const {
        rows: [{ acknowledged }],
      } = await db.query<{ acknowledged: boolean }>(
        "SELECT acknowledge_storage_quota_notice($1,$2) AS acknowledged",
        [workspace, id],
      );
      if (!acknowledged) throw new NotFoundException();
    });
  }

  @Put("chat/:id/read")
  @HttpCode(204)
  readChat(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const token = session(req);
    return inWorkspace(token, workspace, "chat", async (db) => {
      const {
        rows: [{ acknowledged }],
      } = await db.query<{ acknowledged: boolean }>(
        "SELECT acknowledge_chat_notice($1,$2,$3) AS acknowledged",
        [workspace, id, digest(token)],
      );
      if (!acknowledged) throw new NotFoundException();
    });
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

  @Put("notes/:id/read")
  @HttpCode(204)
  readNoteMention(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "notes", async (db) => {
      const { rowCount } = await db.query(
        "UPDATE note_comment_mentions SET read_at=coalesce(read_at,now()) WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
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
    @Query("before", new ParseUUIDPipe({ optional: true }))
    before: string | undefined,
    @Query("status") status: unknown,
  ) {
    const unread = unreadOnly(status);
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      const { rows } = await db.query(
        `SELECT 'security' AS source,e.notice_id AS id,e.kind,e.occurred_at,r.notice_id IS NOT NULL AS is_read
         FROM account_events e
         LEFT JOIN account_notice_reads r ON r.user_id=e.user_id AND r.notice_id=e.notice_id
         WHERE e.user_id=$1 AND (NOT $3::boolean OR r.notice_id IS NULL)
           AND ($2::uuid IS NULL OR (e.occurred_at,e.id)<(
             SELECT occurred_at,id FROM account_events WHERE user_id=$1 AND notice_id=$2
           ))
         ORDER BY e.occurred_at DESC,e.id DESC LIMIT 31`,
        [user.id, before ?? null, unread],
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
