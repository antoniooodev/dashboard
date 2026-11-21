import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { field, reserveCreation } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

async function requireTask(db: PoolClient, workspace: string, task: string) {
  if (
    !(
      await db.query("SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2", [
        workspace,
        task,
      ])
    ).rowCount
  )
    throw new NotFoundException();
}

@Controller("workspaces/:workspace/tasks/:task/comments")
export class TaskCommentsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Query("before", new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      await requireTask(db, workspace, task);
      const { rows } = await db.query(
        `SELECT c.id,c.body,i.name AS author,c.created_at
         FROM task_comments c JOIN identities i ON i.id=c.author_id
         WHERE c.workspace_id=$1 AND c.task_id=$2 AND ($3::uuid IS NULL OR (c.created_at,c.id)<(
           SELECT created_at,id FROM task_comments WHERE workspace_id=$1 AND task_id=$2 AND id=$3
         )) ORDER BY c.created_at DESC,c.id DESC LIMIT 21`,
        [workspace, task, before ?? null],
      );
      return { items: rows.slice(0, 20), next: rows[20] ? rows[19].id : null };
    });
  }

  @Post() post(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Body() body: unknown,
  ) {
    const comment = field(body, "body", 4000);
    const key = req.get("idempotency-key");
    if (!key || comment.includes("\0") || /\p{Surrogate}/u.test(comment))
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      await requireTask(db, workspace, task);
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "task_comment",
        key,
        [task.toLowerCase(), comment],
      );
      if (!replay)
        await db.query(
          "INSERT INTO task_comments(workspace_id,task_id,id,author_id,body) VALUES($1,$2,$3,$4,$5)",
          [workspace, task, id, user, comment],
        );
      return { id };
    });
  }
}
