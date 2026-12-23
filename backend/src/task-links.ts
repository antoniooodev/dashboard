import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { reserveCreation, uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

const targetColumns = {
  note: "note_id",
  event: "event_id",
  file: "file_id",
  meeting: "event_id",
};
const pageSize = 20;

function targetKind(value: unknown) {
  if (
    value !== "note" &&
    value !== "event" &&
    value !== "file" &&
    value !== "meeting"
  )
    throw new BadRequestException();
  return value;
}

function cursor(value: unknown) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !uuid.test(value))
    throw new BadRequestException();
  return value;
}

function paginate<T extends { id: string }>(rows: T[]) {
  return {
    entries: rows.slice(0, pageSize),
    next: rows[pageSize] ? rows[pageSize - 1].id : null,
  };
}

async function requireTask(
  db: PoolClient,
  workspace: string,
  id: string,
  edit = false,
) {
  if (
    !(
      await db.query(
        "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND (NOT $3::boolean OR NOT shared OR assignee_id=app_user_id())",
        [workspace, id, edit],
      )
    ).rowCount
  )
    throw new NotFoundException();
}

@Controller("workspaces/:workspace/tasks/:id/links")
export class TaskLinksController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("after") after: unknown,
  ) {
    const start = cursor(after);
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db, _user, modules) => {
        await requireTask(db, workspace, id);
        const { rows } = await db.query(
          `SELECT l.id,r.id AS resource_id,r.kind,r.title,r.folder_id,r.page_id,e.meeting_id
         FROM task_links l JOIN visible_task_link_targets r
           ON r.workspace_id=l.workspace_id AND r.kind=l.kind AND r.id=l.resource_id
         LEFT JOIN calendar_entries e ON e.workspace_id=r.workspace_id AND r.kind='event' AND e.id=r.id
         WHERE l.workspace_id=$1 AND l.task_id=$2 AND ($3::uuid IS NULL OR l.id>$3)
           AND (r.kind<>'file' OR $4) ORDER BY l.id LIMIT $5`,
          [workspace, id, start, modules.storage, pageSize + 1],
        );
        return paginate(
          rows.map(({ meeting_id, ...link }) => ({
            ...link,
            ...(meeting_id && { meeting_id }),
          })),
        );
      },
    );
  }

  @Get("candidates") candidates(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("kind") input: unknown,
    @Query("q") query: unknown,
    @Query("after") after: unknown,
  ) {
    const kind = targetKind(input);
    const start = cursor(after);
    const q = query ?? "";
    if (typeof q !== "string" || q.length > 160 || q.includes("\0"))
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db, _user, modules) => {
        await requireTask(db, workspace, id, true);
        if (kind === "file" && !modules.storage) return paginate([]);
        const { rows } = await db.query(
          `SELECT r.id,r.title FROM visible_task_link_targets r
         WHERE r.workspace_id=$1 AND r.kind=CASE WHEN $3='meeting' THEN 'event' ELSE $3 END AND ($4::uuid IS NULL OR r.id>$4)
           AND ($3<>'meeting' OR EXISTS (
             SELECT 1 FROM calendar_entries e WHERE e.workspace_id=r.workspace_id AND e.id=r.id AND e.meeting_id=r.id))
           AND strpos(lower(r.title),lower($5))>0
           AND NOT EXISTS (SELECT FROM task_links l WHERE l.workspace_id=r.workspace_id
             AND l.task_id=$2 AND l.kind=r.kind AND l.resource_id=r.id)
         ORDER BY r.id LIMIT $6`,
          [workspace, id, kind, start, q.trim(), pageSize + 1],
        );
        return paginate(rows);
      },
    );
  }

  @Post()
  @HttpCode(204)
  add(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { kind?: unknown; resource_id?: unknown },
  ) {
    const kind = targetKind(body?.kind);
    if (typeof body?.resource_id !== "string" || !uuid.test(body.resource_id))
      throw new BadRequestException();
    const resource = body.resource_id.toLowerCase();
    const key = req.get("idempotency-key");
    if (!key) throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db, user, modules) => {
        await requireTask(db, workspace, id, true);
        if (kind === "file" && !modules.storage) throw new NotFoundException();
        const receipt = await reserveCreation(
          db,
          workspace,
          user,
          "task_link",
          key,
          [id.toLowerCase(), kind, resource],
        );
        const { rowCount } = await db.query(
          `WITH target AS (
           SELECT id FROM visible_task_link_targets WHERE workspace_id=$1 AND kind=CASE WHEN $4='meeting' THEN 'event' ELSE $4 END AND id=$5
             AND ($4<>'meeting' OR EXISTS (SELECT 1 FROM calendar_entries WHERE workspace_id=$1 AND id=$5 AND meeting_id=$5))
         ), inserted AS (
           INSERT INTO task_links(workspace_id,task_id,id,${targetColumns[kind]})
           SELECT $1,$2,$3,id FROM target WHERE NOT $6::boolean
           ON CONFLICT(workspace_id,task_id,kind,resource_id) DO NOTHING
         )
         SELECT 1 FROM target`,
          [workspace, id, receipt.id, kind, resource, receipt.replay],
        );
        if (!rowCount) throw new NotFoundException();
      },
    );
  }

  @Delete(":link")
  @HttpCode(204)
  remove(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("link", ParseUUIDPipe) link: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db, _user, modules) => {
        await requireTask(db, workspace, id, true);
        await db.query(
          "DELETE FROM task_links WHERE workspace_id=$1 AND task_id=$2 AND id=$3 AND (kind<>'file' OR $4)",
          [workspace, id, link, modules.storage],
        );
      },
    );
  }
}
