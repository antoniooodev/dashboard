import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

function field(body: unknown, key: string, limit: number) {
  const value =
    body && typeof body === "object" ? Reflect.get(body, key) : null;
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
    throw new BadRequestException();
  return value.trim();
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Controller("workspaces/:workspace")
export class DashboardController {
  @Get("overview") overview(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(session(req), workspace, async (db) => {
      const projects = await db.query(
        `SELECT p.id,p.name,p.category,p.color,count(t.id)::int AS total,
        count(t.completed_at)::int AS completed FROM projects p LEFT JOIN tasks t ON
        t.workspace_id=p.workspace_id AND t.project_id=p.id WHERE p.workspace_id=$1
        GROUP BY p.workspace_id,p.id ORDER BY p.name`,
        [workspace],
      );
      const tasks = await db.query(
        `SELECT id,title,project_id,due,priority,completed_at IS NOT NULL AS done,version
        FROM tasks WHERE workspace_id=$1 ORDER BY (completed_at IS NOT NULL),due,title,id`,
        [workspace],
      );
      const trend = await db.query(
        `SELECT d::date AS day,
        (SELECT count(*)::int FROM tasks WHERE workspace_id=$1 AND created_at>=d AND created_at<d+interval '1 day') AS opened,
        (SELECT count(*)::int FROM tasks WHERE workspace_id=$1 AND completed_at>=d AND completed_at<d+interval '1 day') AS closed
        FROM generate_series(current_date-13,current_date, interval '1 day') d ORDER BY d`,
        [workspace],
      );
      return { projects: projects.rows, tasks: tasks.rows, trend: trend.rows };
    });
  }

  @Post("projects") project(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const name = field(body, "name", 100),
      category = field(body, "category", 60),
      color = field(body, "color", 12);
    if (!["violet", "teal", "blue", "amber"].includes(color))
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      async (db) =>
        (
          await db.query(
            "INSERT INTO projects(workspace_id,name,category,color) VALUES($1,$2,$3,$4) RETURNING id",
            [workspace, name, category, color],
          )
        ).rows[0],
    );
  }

  @Post("tasks") task(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const title = field(body, "title", 160),
      project = field(body, "project_id", 36),
      due = field(body, "due", 10),
      priority = field(body, "priority", 8);
    const date = new Date(due + "T12:00:00Z");
    if (
      !uuid.test(project) ||
      !/^\d{4}-\d{2}-\d{2}$/.test(due) ||
      Number.isNaN(date.valueOf()) ||
      date.toISOString().slice(0, 10) !== due ||
      !["Alta", "Media", "Bassa"].includes(priority)
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, async (db, user) => {
      const result = await db.query(
        `INSERT INTO tasks(workspace_id,owner_id,project_id,title,due,priority)
        SELECT workspace_id,$1,id,$2,$3,$4 FROM projects WHERE workspace_id=$5 AND id=$6 RETURNING id`,
        [user, title, due, priority, workspace, project],
      );
      if (!result.rowCount) throw new NotFoundException();
      return result.rows[0];
    });
  }

  @Patch("tasks/:id") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { done?: boolean; version?: number },
  ) {
    if (typeof body?.done !== "boolean" || !Number.isSafeInteger(body.version))
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, async (db) => {
      const result = await db.query(
        `UPDATE tasks SET completed_at=CASE WHEN $3::boolean THEN coalesce(completed_at,now()) ELSE NULL END,
        version=version+1 WHERE workspace_id=$1 AND id=$2 AND version=$4 RETURNING version`,
        [workspace, id, body.done, body.version],
      );
      if (result.rowCount) return result.rows[0];
      if (
        (
          await db.query(
            "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2",
            [workspace, id],
          )
        ).rowCount
      )
        throw new ConflictException();
      throw new NotFoundException();
    });
  }
}
