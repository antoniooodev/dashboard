import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { reserveCreation, uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

const pageSize = 25;

function nullableId(value: unknown) {
  if (value === null) return null;
  if (typeof value !== "string" || !uuid.test(value))
    throw new BadRequestException();
  return value.toLowerCase();
}

function commandError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409") throw new ConflictException();
  }
  throw error;
}

export async function setTaskParent(
  db: PoolClient,
  workspace: string,
  task: string,
  parent: string | null,
  expected: string | null,
) {
  const { rows } = await db
    .query("SELECT set_task_parent($1,$2,$3,$4) AS id", [
      workspace,
      task,
      parent,
      expected,
    ])
    .catch(commandError);
  return rows[0] as { id: string | null };
}

async function sourceTask(db: PoolClient, workspace: string, task: string) {
  const {
    rows: [source],
  } = await db.query(
    "SELECT (NOT shared OR assignee_id=app_user_id()) AS can_edit FROM tasks WHERE workspace_id=$1 AND id=$2",
    [workspace, task],
  );
  if (!source) throw new NotFoundException();
  return source as { can_edit: boolean };
}

const relatedTaskFields = `r.id,t.id AS task_id,t.title,t.due,t.milestone,
  CASE WHEN t.completed_at IS NOT NULL THEN 'done' ELSE t.uncompleted_status END AS status`;

@Controller("workspaces/:workspace/tasks/:task/relationships")
export class TaskRelationshipsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Query("after") after?: string,
  ) {
    const cursor = nullableId(after ?? null);
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db) => {
        const { can_edit } = await sourceTask(db, workspace, task);
        const {
          rows: [parent],
        } = await db.query(
          `SELECT ${relatedTaskFields} FROM task_relationships r
          JOIN tasks t ON t.workspace_id=r.workspace_id AND t.id=r.target_id
          WHERE r.workspace_id=$1 AND r.task_id=$2 AND r.kind='parent'`,
          [workspace, task],
        );
        const { rows } = await db.query(
          `SELECT ${relatedTaskFields},
          CASE WHEN r.kind='parent' THEN 'child' WHEN r.task_id=$2 THEN 'prerequisite' ELSE 'dependent' END AS kind
          FROM task_relationships r JOIN tasks t ON t.workspace_id=r.workspace_id
            AND t.id=CASE WHEN r.task_id=$2 THEN r.target_id ELSE r.task_id END
          WHERE r.workspace_id=$1 AND
            (r.target_id=$2 OR (r.task_id=$2 AND r.kind='dependency'))
            AND ($3::uuid IS NULL OR r.id>$3)
          ORDER BY r.id LIMIT $4`,
          [workspace, task, cursor, pageSize + 1],
        );
        return {
          parent: parent ?? null,
          entries: rows.slice(0, pageSize),
          next: rows[pageSize] ? rows[pageSize - 1].id : null,
          can_edit,
        };
      },
      { recordActivity: false },
    );
  }

  @Get("candidates") candidates(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Query("q") input?: string,
    @Query("after") after?: string,
  ) {
    const q = input ?? "";
    if (typeof q !== "string" || q.length > 160 || q.includes("\0"))
      throw new BadRequestException();
    const cursor = nullableId(after ?? null);
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db) => {
        if (!(await sourceTask(db, workspace, task)).can_edit)
          throw new NotFoundException();
        const { rows } = await db.query(
          `SELECT t.id,t.title FROM tasks s JOIN tasks t
          ON t.workspace_id=s.workspace_id AND t.id<>s.id AND t.shared=s.shared
          AND ((NOT s.shared AND t.owner_id=s.owner_id) OR (s.shared AND t.project_id=s.project_id))
          WHERE s.workspace_id=$1 AND s.id=$2 AND strpos(lower(t.title),lower($3))>0
            AND ($4::uuid IS NULL OR t.id>$4)
          ORDER BY t.id LIMIT $5`,
          [workspace, task, q.trim(), cursor, pageSize + 1],
        );
        return {
          entries: rows.slice(0, pageSize),
          next: rows[pageSize] ? rows[pageSize - 1].id : null,
        };
      },
      { recordActivity: false },
    );
  }

  @Put("parent") parent(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Body()
    body: { parent_id?: unknown; expected_relationship_id?: unknown } | null,
  ) {
    const parent = nullableId(body?.parent_id);
    const expected = nullableId(body?.expected_relationship_id);
    return inWorkspace(session(req), workspace, "tasks", (db) =>
      setTaskParent(db, workspace, task, parent, expected),
    );
  }

  @Post("dependencies")
  @HttpCode(204)
  addDependency(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Body() body: { task_id?: unknown } | null,
  ) {
    const target = nullableId(body?.task_id);
    const key = req.get("idempotency-key");
    if (!target || !key) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "task_link",
        key,
        ["dependency", task.toLowerCase(), target],
      );
      await db
        .query("SELECT save_task_dependency($1,$2,$3,$4,$5)", [
          workspace,
          task,
          target,
          id,
          replay,
        ])
        .catch(commandError);
    });
  }

  @Delete("dependencies/:relation")
  @HttpCode(204)
  deleteDependency(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Param("relation", ParseUUIDPipe) relation: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      await db
        .query("SELECT delete_task_dependency($1,$2,$3)", [
          workspace,
          task,
          relation,
        ])
        .catch(commandError);
    });
  }
}
