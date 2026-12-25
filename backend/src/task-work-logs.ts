import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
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
import { uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { civilDay } from "./task-fields.js";

const pageSize = 25;

async function activity(db: PoolClient, workspace: string, task: string) {
  const {
    rows: [scope],
  } = await db.query<{
    project_id: string;
    shared: boolean;
    can_log: boolean;
    can_review: boolean;
    today: string;
  }>(
    `SELECT project_id,shared,CASE WHEN shared THEN assignee_id IS NOT DISTINCT FROM app_user_id() ELSE owner_id=app_user_id() END AS can_log,
      shared AND project_manager(workspace_id,project_id) AS can_review,current_date AS today
      FROM tasks WHERE workspace_id=$1 AND id=$2`,
    [workspace, task],
  );
  if (!scope) throw new NotFoundException();
  return scope;
}

@Controller("workspaces/:workspace/tasks/:task/work-logs")
export class TaskWorkLogsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const { shared, can_log, can_review, today } = await activity(
        db,
        workspace,
        task,
      );
      if (
        after &&
        !(
          await db.query(
            "SELECT 1 FROM task_work_logs WHERE workspace_id=$1 AND task_id=$2 AND id=$3",
            [workspace, task, after],
          )
        ).rowCount
      )
        throw new NotFoundException();
      const { rows } = await db.query<{ id: string }>(
        `SELECT l.id,l.worked_on,l.minutes,l.author_id=$3 AS own,i.name AS author,
          CASE WHEN l.review_project_id IS NULL THEN 'logged' ELSE coalesce(l.decision,'submitted') END AS status,
          $4::boolean AND l.author_id<>$3 AND l.review_project_id IS NOT NULL AND l.decision IS NULL AS can_decide
          FROM task_work_logs l LEFT JOIN identities i ON i.id=l.author_id
            AND active_workspace_member(l.author_id,l.workspace_id)
          WHERE l.workspace_id=$1 AND l.task_id=$2
          AND ($5::uuid IS NULL OR (l.created_at,l.id)<(SELECT a.created_at,a.id FROM task_work_logs a
            WHERE a.workspace_id=$1 AND a.task_id=$2 AND a.id=$5))
          ORDER BY l.created_at DESC,l.id DESC LIMIT $6`,
        [workspace, task, user, can_review, after ?? null, pageSize + 1],
      );
      const entries = rows.slice(0, pageSize);
      return {
        entries,
        next: rows.length > pageSize ? entries.at(-1)!.id : null,
        can_log,
        can_submit: can_log && shared,
        today,
      };
    });
  }

  @Post() log(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Body()
    body: { worked_on?: unknown; minutes?: unknown; submit?: unknown } | null,
  ) {
    const key = req.get("idempotency-key");
    const workedOn = civilDay(body?.worked_on);
    const minutes = body?.minutes;
    const submit = body?.submit;
    if (
      !key ||
      !uuid.test(key) ||
      typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < 1 ||
      minutes > 1440 ||
      typeof submit !== "boolean"
    )
      throw new BadRequestException("Invalid work log");

    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const scope = await activity(db, workspace, task);
      if (!scope.can_log) throw new ForbiddenException();
      if (workedOn > scope.today || (submit && !scope.shared))
        throw new BadRequestException();
      const reviewProject = submit ? scope.project_id : null;
      const {
        rows: [inserted],
      } = await db.query<{ id: string }>(
        `INSERT INTO task_work_logs(workspace_id,task_id,author_id,request_id,worked_on,minutes,review_project_id)
          VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(workspace_id,author_id,request_id) DO NOTHING RETURNING id`,
        [workspace, task, user, key, workedOn, minutes, reviewProject],
      );
      if (inserted) return inserted;
      const {
        rows: [receipt],
      } = await db.query<{ id: string }>(
        `SELECT id FROM task_work_logs WHERE workspace_id=$1 AND task_id=$2 AND author_id=$3 AND request_id=$4
          AND worked_on=$5 AND minutes=$6 AND review_project_id IS NOT DISTINCT FROM $7::uuid`,
        [workspace, task, user, key, workedOn, minutes, reviewProject],
      );
      if (!receipt) throw new ConflictException("Work log request key changed");
      return receipt;
    });
  }

  @Put(":entry/decision") decide(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("task", ParseUUIDPipe) task: string,
    @Param("entry", ParseUUIDPipe) entry: string,
    @Body() body: { decision?: unknown } | null,
  ) {
    const decision = body?.decision;
    if (decision !== "approved" && decision !== "rejected")
      throw new BadRequestException();
    const token = session(req);
    return inWorkspace(token, workspace, "tasks", async (db) => {
      try {
        const {
          rows: [saved],
        } = await db.query(
          "SELECT decide_task_work_log($1,$2,$3,$4,$5) AS status",
          [workspace, task, entry, decision, digest(token)],
        );
        return saved;
      } catch (reason) {
        if (reason instanceof Error && "code" in reason) {
          if (reason.code === "PT404") throw new NotFoundException();
          if (reason.code === "PT409") throw new ConflictException();
          if (reason.code === "PT428")
            throw new HttpException(
              "Recent multifactor authentication required",
              428,
            );
        }
        throw reason;
      }
    });
  }
}
