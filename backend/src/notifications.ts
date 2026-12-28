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
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import {
  chatConfigured,
  currentUser,
  digest,
  inWorkspace,
  transaction,
  type WorkspaceModule,
} from "./database.js";
import { session } from "./identity.js";
import { visibleNotificationRows } from "./visible-notifications.js";

type Acknowledge = (
  db: PoolClient,
  values: { workspace: string; id: string; user: string; token: string },
) => Promise<boolean>;

const callAcknowledge =
  (statement: string, withSession = false): Acknowledge =>
  async (db, { workspace, id, token }) =>
    (
      await db.query<{ known: boolean }>(`SELECT ${statement} AS known`, [
        workspace,
        id,
        ...(withSession ? [digest(token)] : []),
      ])
    ).rows[0].known;
const changeAcknowledge =
  (statement: string, withUser = true): Acknowledge =>
  async (db, { workspace, id, user }) =>
    Boolean(
      (await db.query(statement, [workspace, id, ...(withUser ? [user] : [])]))
        .rowCount,
    );

/** How each kind of notice is marked as read, and the module it belongs to. */
const sources: Record<
  string,
  { module: WorkspaceModule; acknowledge: Acknowledge }
> = {
  calendar: {
    module: "calendar",
    acknowledge: changeAcknowledge(
      `UPDATE calendar_invitations i SET read_revision=greatest(i.read_revision,n.revision)
       FROM calendar_notices n WHERE n.workspace_id=$1 AND n.id=$2 AND i.workspace_id=n.workspace_id
         AND i.event_id=n.event_id AND i.user_id=$3`,
    ),
  },
  assignment: {
    module: "tasks",
    acknowledge: changeAcknowledge(
      `WITH notice AS (
         SELECT notice_id FROM visible_assignment_notices WHERE workspace_id=$1 AND notice_id=$2
       ), inserted AS (
         INSERT INTO assignment_notice_reads(workspace_id,notice_id,user_id)
         SELECT $1,notice_id,$3 FROM notice ON CONFLICT DO NOTHING
       )
       SELECT 1 FROM notice`,
    ),
  },
  deadline: {
    module: "tasks",
    acknowledge: changeAcknowledge(
      `WITH notice AS (
         SELECT task_id,notice_id FROM visible_task_deadline_notices WHERE workspace_id=$1 AND notice_id=$2
       ), inserted AS (
         INSERT INTO task_deadline_reads(workspace_id,task_id,notice_id,user_id)
         SELECT $1,task_id,notice_id,$3 FROM notice ON CONFLICT DO NOTHING
       )
       SELECT 1 FROM notice`,
    ),
  },
  finance: {
    module: "finance",
    acknowledge: callAcknowledge("acknowledge_finance_notice($1,$2,$3)", true),
  },
  storage: {
    module: "storage",
    acknowledge: callAcknowledge("acknowledge_storage_quota_notice($1,$2)"),
  },
  transfers: {
    module: "storage",
    acknowledge: callAcknowledge("acknowledge_transfer_notice($1,$2)"),
  },
  chat: {
    module: "chat",
    acknowledge: callAcknowledge("acknowledge_chat_notice($1,$2,$3)", true),
  },
  calls: {
    module: "chat",
    acknowledge: callAcknowledge("acknowledge_missed_call($1,$2)"),
  },
  notes: {
    module: "notes",
    acknowledge: changeAcknowledge(
      "UPDATE note_comment_mentions SET read_at=coalesce(read_at,now()) WHERE workspace_id=$1 AND id=$2",
      false,
    ),
  },
};
const inboxRows = visibleNotificationRows("$5", {
  source: "$3",
  session: "$4",
});
const isInboxSource = (value: unknown) =>
  typeof value === "string" && Object.hasOwn(sources, value);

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
        `WITH visible AS NOT MATERIALIZED (${inboxRows}
        ), anchor AS (
          SELECT coalesce(occurred_at,'-infinity') AS sort_at,source,id FROM visible WHERE source=$6 AND id=$7
        )
        SELECT * FROM visible v
        WHERE (NOT $8::boolean OR NOT v.is_read)
          AND ($3::text IS NULL OR v.source=$3)
          AND ($7::uuid IS NULL OR (coalesce(v.occurred_at,'-infinity'),v.source,v.id)<(SELECT sort_at,source,id FROM anchor))
        ORDER BY coalesce(v.occurred_at,'-infinity') DESC,v.source DESC,v.id DESC LIMIT 31`,
        [
          workspace,
          user,
          filter ?? null,
          digest(token),
          chatConfigured,
          source,
          id,
          unread,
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

  /** What the bell shows. Messages have their own signs, mentions excepted. */
  @Get("bell") bell(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db, user) => {
        const { rows } = await db.query(
          `WITH visible AS MATERIALIZED (${inboxRows})
           SELECT source,id,resource_id,title,event_day,kind,occurred_at,is_read,due,message_sequence,
             count(*) FILTER (WHERE NOT is_read) OVER ()::integer AS unread
           FROM visible WHERE kind<>'chat_message'
           ORDER BY coalesce(occurred_at,'-infinity') DESC,source DESC,id DESC LIMIT 30`,
          [workspace, user, null, digest(token), chatConfigured],
        );
        return {
          unread: rows[0]?.unread ?? 0,
          items: rows.map(({ unread: _unread, message_sequence, ...item }) =>
            message_sequence == null ? item : { ...item, message_sequence },
          ),
        };
      },
      { recordActivity: false },
    );
  }

  @Put("read")
  @HttpCode(204)
  async readAll(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    await inWorkspace(token, workspace, "overview", async (db, user) => {
      const { rows } = await db.query<{ source: string; id: string }>(
        `WITH visible AS MATERIALIZED (${inboxRows})
         SELECT source,id FROM visible WHERE NOT is_read AND kind<>'chat_message'
           LIMIT 500`,
        [workspace, user, null, digest(token), chatConfigured],
      );
      for (const { source, id } of rows)
        await sources[source].acknowledge(db, { workspace, id, user, token });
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

  @Put(":source/:id/read")
  @HttpCode(204)
  async read(
    @Req() req: Request,
    @Query("workspace", ParseUUIDPipe) workspace: string,
    @Param("source") source: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    if (!isInboxSource(source)) throw new NotFoundException();
    const { module, acknowledge } = sources[source];
    const token = session(req);
    await inWorkspace(token, workspace, module, async (db, user) => {
      if (!(await acknowledge(db, { workspace, id, user, token })))
        throw new NotFoundException();
    });
  }
}
