import {
  BadRequestException,
  Body,
  ConflictException,
  ForbiddenException,
  Put,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Query,
} from "@nestjs/common";
import type { Request } from "express";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";

function field(body: unknown, key: string, limit: number) {
  const value =
    body && typeof body === "object" ? Reflect.get(body, key) : null;
  if (typeof value !== "string" || !value.trim() || value.trim().length > limit)
    throw new BadRequestException();
  return value.trim();
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The receipt and resource share a transaction. A failed creation rolls back both.
async function reserveCreation(
  db: PoolClient,
  workspace: string,
  user: string,
  operation: "task" | "project",
  key: string | undefined,
  fields: string[],
) {
  const id = randomUUID();
  if (key === undefined) return { id, replay: false };
  if (!uuid.test(key)) throw new BadRequestException();
  const fingerprint = digest(JSON.stringify(fields));
  const args = [workspace, user, operation, key];
  const inserted = await db.query(
    "INSERT INTO create_requests(workspace_id,user_id,operation,request_id,fingerprint,resource_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
    [...args, fingerprint, id],
  );
  if (inserted.rowCount) return { id, replay: false };
  const { rows } = await db.query(
    "SELECT resource_id,fingerprint FROM create_requests WHERE workspace_id=$1 AND user_id=$2 AND operation=$3 AND request_id=$4",
    args,
  );
  if (rows[0]?.fingerprint !== fingerprint) throw new ConflictException();
  return { id: rows[0].resource_id as string, replay: true };
}

function taskFields(body: unknown) {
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
    !["Alta", "Media", "Bassa", "Urgente"].includes(priority)
  )
    throw new BadRequestException();
  return { title, project, due, priority };
}

@Controller("workspaces/:workspace")
export class DashboardController {
  @Get("overview") overview(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user, modules) => {
        const projects = await db.query(
          `SELECT p.id,p.name,p.category,p.color,p.lead_id IS NOT NULL AS has_lead,project_manager(p.workspace_id,p.id) AS can_manage,
        EXISTS(SELECT 1 FROM project_members pm WHERE pm.workspace_id=p.workspace_id AND pm.project_id=p.id AND pm.user_id=$2) AS joined, count(t.id)::int AS total,
        count(t.completed_at)::int AS completed FROM projects p LEFT JOIN tasks t ON
        t.workspace_id=p.workspace_id AND t.project_id=p.id AND (NOT t.shared OR t.assignee_id=$2) WHERE p.workspace_id=$1
        GROUP BY p.workspace_id,p.id ORDER BY p.name`,
          [workspace, user],
        );
        const tasks = await db.query(
          `SELECT id,title,project_id,due,priority,shared,completed_at IS NOT NULL AS done,version,
        CASE WHEN completed_at IS NULL THEN uncompleted_status ELSE 'done' END AS status
        FROM tasks WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) ORDER BY (completed_at IS NOT NULL),due,title,id`,
          [workspace, user],
        );
        const trend = await db.query(
          `SELECT d::date AS day,
        (SELECT count(*)::int FROM tasks WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) AND created_at>=d AND created_at<d+interval '1 day') AS opened,
        (SELECT count(*)::int FROM tasks WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) AND completed_at>=d AND completed_at<d+interval '1 day') AS closed
        FROM generate_series(current_date-13,current_date, interval '1 day') d ORDER BY d`,
          [workspace, user],
        );
        const notices = await db.query(
          `SELECT t.id,t.title,e.occurred_at FROM tasks t JOIN LATERAL (SELECT actor_id,occurred_at FROM assignment_events WHERE workspace_id=t.workspace_id AND task_id=t.id ORDER BY version DESC LIMIT 1) e ON true WHERE t.workspace_id=$1 AND t.shared AND t.assignee_id=$2 AND e.actor_id<>$2 ORDER BY e.occurred_at DESC LIMIT 20`,
          [workspace, user],
        );
        const permission = await db.query(
          "SELECT may_create_projects FROM memberships WHERE workspace_id=$1 AND user_id=$2",
          [workspace, user],
        );
        return {
          projects: projects.rows,
          tasks: tasks.rows,
          assignments: notices.rows,
          trend: modules.tasks ? trend.rows : [],
          modules,
          canCreateProject:
            modules.projects && permission.rows[0].may_create_projects,
        };
      },
    );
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
      "projects",
      async (db, user) => {
        if (
          !(
            await db.query(
              "SELECT 1 FROM memberships WHERE workspace_id=$1 AND user_id=$2 AND may_create_projects",
              [workspace, user],
            )
          ).rowCount
        )
          throw new ForbiddenException();
        const { id, replay } = await reserveCreation(
          db,
          workspace,
          user,
          "project",
          req.get("idempotency-key"),
          [name, category, color],
        );
        if (!replay)
          await db.query(
            "INSERT INTO projects(workspace_id,id,name,category,color) VALUES($1,$2,$3,$4,$5)",
            [workspace, id, name, category, color],
          );
        return { id };
      },
    );
  }

  @Post("tasks") task(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const { title, project, due, priority } = taskFields(body);
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "task",
        req.get("idempotency-key"),
        [title, project, due, priority],
      );
      if (replay) return { id };
      const result = await db.query(
        `INSERT INTO tasks(workspace_id,owner_id,project_id,title,due,priority,id)
        SELECT workspace_id,$1,id,$2,$3,$4,$7 FROM projects WHERE workspace_id=$5 AND id=$6 RETURNING id`,
        [user, title, due, priority, workspace, project, id],
      );
      if (!result.rowCount) throw new NotFoundException();
      return result.rows[0];
    });
  }

  @Get("tasks/:id/history") history(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("before") before?: string,
  ) {
    if (
      before !== undefined &&
      (typeof before !== "string" ||
        !/^[1-9][0-9]{0,9}$/.test(before) ||
        Number(before) > 2147483647)
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const task = await db.query(
        "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!task.rowCount) throw new NotFoundException();
      const { rows } = await db.query(
        `SELECT * FROM (
           SELECT task_version AS version, 'status' AS kind, previous_status,status,changed_at,
             NULL::text AS previous_assignee,NULL::text AS assignee FROM task_status_history
           WHERE workspace_id=$1 AND task_id=$2 AND ($3::int IS NULL OR task_version<$3)
           UNION ALL
           SELECT e.version,'assignment',NULL,NULL,e.occurred_at,old_user.name,new_user.name
           FROM assignment_events e LEFT JOIN identities old_user ON old_user.id=e.previous_assignee
           LEFT JOIN identities new_user ON new_user.id=e.assignee_id
           WHERE e.workspace_id=$1 AND e.task_id=$2 AND ($3::int IS NULL OR e.version<$3)
         ) events ORDER BY version DESC LIMIT 21`,
        [workspace, id, before ?? null],
      );
      const entries = rows.slice(0, 20);
      return {
        entries,
        nextBefore: rows.length > 20 ? entries[19].version : null,
      };
    });
  }

  @Get("tasks/:id/notes") notes(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const result = await db.query(
        `SELECT coalesce(n.text,'') AS text,coalesce(n.version,0) AS version FROM tasks t
        LEFT JOIN task_notepads n ON n.workspace_id=t.workspace_id AND n.task_id=t.id AND n.author_id=app_user_id()
        WHERE t.workspace_id=$1 AND t.id=$2`,
        [workspace, id],
      );
      if (!result.rowCount) throw new NotFoundException();
      return result.rows[0];
    });
  }

  @Put("tasks/:id/notes") saveNotes(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { text?: string; version?: number },
  ) {
    if (
      typeof body?.text !== "string" ||
      body.text.length > 10000 ||
      body.text.includes("\0") ||
      typeof body.version !== "number" ||
      !Number.isSafeInteger(body.version) ||
      body.version < 0 ||
      body.version > 2147483647
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const task = await db.query(
        "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
        [workspace, id],
      );
      if (!task.rowCount) throw new NotFoundException();
      const result =
        body.version === 0
          ? await db.query(
              "INSERT INTO task_notepads(workspace_id,task_id,author_id,text,version) VALUES ($1,$2,app_user_id(),$3,1) ON CONFLICT DO NOTHING RETURNING version",
              [workspace, id, body.text],
            )
          : await db.query(
              "UPDATE task_notepads SET text=$3,version=version+1 WHERE workspace_id=$1 AND task_id=$2 AND author_id=app_user_id() AND version=$4 RETURNING version",
              [workspace, id, body.text, body.version],
            );
      if (!result.rowCount) throw new ConflictException();
      return result.rows[0];
    });
  }

  @Put("tasks/:id/details") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version?: number },
  ) {
    const { title, project, due, priority } = taskFields(body);
    if (!Number.isSafeInteger(body.version)) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      if (
        !(
          await db.query(
            "SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2",
            [workspace, project],
          )
        ).rowCount
      )
        throw new NotFoundException();
      const result = await db.query(
        "UPDATE tasks SET title=$3,project_id=$4,due=$5,priority=$6,version=version+1 WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id()) AND version=$7 AND (NOT shared OR project_id=$4) RETURNING version",
        [workspace, id, title, project, due, priority, body.version],
      );
      if (result.rowCount) return result.rows[0];
      if (
        (
          await db.query(
            "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id())",
            [workspace, id],
          )
        ).rowCount
      )
        throw new ConflictException();
      throw new NotFoundException();
    });
  }

  @Patch("tasks/:id") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { done?: boolean; status?: string; version?: number },
  ) {
    if (
      typeof body?.version !== "number" ||
      !Number.isInteger(body.version) ||
      body.version < 1 ||
      body.version > 2147483647
    )
      throw new BadRequestException();
    // The original v1 completion command remains available to existing clients.
    let status = body.status;
    if (status === undefined) {
      if (typeof body.done !== "boolean") throw new BadRequestException();
      status = body.done ? "done" : "todo";
    } else if (
      body.done !== undefined ||
      ![
        "backlog",
        "todo",
        "in_progress",
        "in_review",
        "done",
        "cancelled",
      ].includes(status)
    ) {
      throw new BadRequestException();
    }
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const result = await db.query(
        `UPDATE tasks SET completed_at=CASE WHEN $3::text='done' THEN coalesce(completed_at,now()) END,
        uncompleted_status=CASE WHEN $3='done' THEN 'todo'
          WHEN $5::boolean AND completed_at IS NULL AND uncompleted_status <> 'cancelled' THEN uncompleted_status
          ELSE $3 END,
        version=version+1 WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id()) AND version=$4 RETURNING version`,
        [workspace, id, status, body.version, body.done === false],
      );
      if (result.rowCount) return result.rows[0];
      if (
        (
          await db.query(
            "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id())",
            [workspace, id],
          )
        ).rowCount
      )
        throw new ConflictException();
      throw new NotFoundException();
    });
  }
}
