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
  PayloadTooLargeException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { field, reserveCreation, uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { readProjectExpenseTotals } from "./expenses.js";
import { session } from "./identity.js";
import {
  projectExportLimit,
  readProjectDetails,
  readProjectOverview,
  readProjectPrerequisites,
  readProjectTaskPlan,
  readProjectTasks,
} from "./project-overview.js";
import { readProjectTimeline, timelineCursor } from "./project-timeline.js";

const statuses = new Set([
  "planned",
  "active",
  "on_hold",
  "completed",
  "cancelled",
  "archived",
]);
function date(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException("Invalid project date");
  const instant = new Date(value + "T00:00:00Z");
  if (
    !Number.isFinite(+instant) ||
    instant.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException("Invalid project date");
  return value;
}

type ProjectInput = {
  code?: unknown;
  description?: unknown;
  status?: unknown;
  starts_on?: unknown;
  ends_on?: unknown;
  workspace_team_id?: unknown;
  shape?: unknown;
  version?: unknown;
};

const colors = [
  "blue",
  "violet",
  "teal",
  "amber",
  "rose",
  "sky",
  "green",
  "earth",
];
/** The interface owns the catalog of solids. Only the form of a name is fixed. */
const shapeName = /^[a-z][a-z0-9-]{0,23}$/;

export function projectFields(body: ProjectInput, editing = false) {
  const name = field(body, "name", 100);
  const category = field(body, "category", 60);
  const color = field(body, "color", 12);
  const description = body.description === undefined ? "" : body.description;
  const status = body.status === undefined ? "active" : body.status;
  const code = typeof body.code === "string" ? body.code.trim() : null;
  const start = date(body.starts_on);
  const end = date(body.ends_on);
  const workspaceTeam = body.workspace_team_id;
  const shape = body.shape;
  if (
    !colors.includes(color) ||
    (shape != null && (typeof shape !== "string" || !shapeName.test(shape))) ||
    [name, category].some(
      (text) => text.includes("\0") || /\p{Surrogate}/u.test(text),
    ) ||
    typeof description !== "string" ||
    description.length > 4000 ||
    description.includes("\0") ||
    /\p{Surrogate}/u.test(description) ||
    typeof status !== "string" ||
    !statuses.has(status) ||
    ((body.code !== undefined || editing) &&
      (!code || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,35}$/.test(code))) ||
    (workspaceTeam != null &&
      (typeof workspaceTeam !== "string" || !uuid.test(workspaceTeam))) ||
    (start && end && start > end)
  )
    throw new BadRequestException("Invalid project details");
  return {
    name,
    category,
    color,
    code: code?.toUpperCase() ?? null,
    description,
    status,
    start,
    end,
    workspaceTeam:
      typeof workspaceTeam === "string"
        ? workspaceTeam.toLowerCase()
        : workspaceTeam,
    // Undefined keeps what the project has, null goes back to the default.
    shape: shape as string | null | undefined,
  };
}

function projectWriteError(error: unknown): never {
  if (error && typeof error === "object") {
    const constraint = "constraint" in error ? error.constraint : undefined;
    if (
      ("code" in error && error.code === "PT404") ||
      constraint === "project_workspace_team"
    )
      throw new NotFoundException("Workspace team unavailable");
    if (constraint === "project_workspace_code")
      throw new ConflictException("Project code already in use");
  }
  throw error;
}

async function dependencyEditor(
  db: PoolClient,
  workspace: string,
  project: string,
) {
  const {
    rows: [source],
  } = await db.query(
    "SELECT project_manager(workspace_id,id) AS can_manage FROM projects WHERE workspace_id=$1 AND id=$2",
    [workspace, project],
  );
  if (!source) throw new NotFoundException();
  return source.can_manage as boolean;
}

@Controller("workspaces/:workspace/projects")
export class ProjectsController {
  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: ProjectInput,
  ) {
    const {
      name,
      category,
      color,
      code,
      description,
      status,
      start,
      end,
      workspaceTeam,
      shape,
    } = projectFields(body);
    const fingerprint = [name, category, color];
    if (code || description || status !== "active" || start || end)
      fingerprint.push(
        JSON.stringify({ code, description, status, start, end }),
      );
    if (workspaceTeam) fingerprint.push("workspace_team_id", workspaceTeam);
    if (shape) fingerprint.push("shape", shape);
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
          fingerprint,
        );
        if (
          replay &&
          workspaceTeam &&
          !(
            await db.query(
              "SELECT 1 FROM workspace_teams WHERE workspace_id=$1 AND id=$2",
              [workspace, workspaceTeam],
            )
          ).rowCount
        )
          throw new NotFoundException("Workspace team unavailable");
        if (!replay)
          await db
            .query(
              "INSERT INTO projects(workspace_id,id,name,category,color,code,description,status,starts_on,ends_on,workspace_team_id,shape) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
              [
                workspace,
                id,
                name,
                category,
                color,
                code,
                description,
                status,
                start,
                end,
                workspaceTeam ?? null,
                shape ?? null,
              ],
            )
            .catch(projectWriteError);
        return { id };
      },
    );
  }

  @Get("team-options") teamOptions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      const { rows } = await db.query(
        "SELECT id,name FROM workspace_teams WHERE workspace_id=$1 ORDER BY name,id",
        [workspace],
      );
      return rows;
    });
  }

  @Get(":id/details") details(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      const result = await readProjectDetails(db, workspace, id);
      if (!result) throw new NotFoundException();
      return result;
    });
  }

  @Get(":id/dependencies") dependencies(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) project: string,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      const can_manage = await dependencyEditor(db, workspace, project);
      const rows = await readProjectPrerequisites(
        db,
        workspace,
        project,
        21,
        after,
      );
      return {
        can_manage,
        items: rows.slice(0, 20),
        next: rows[20] ? rows[19].id : null,
      };
    });
  }

  @Get(":id/dependency-options") dependencyOptions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) project: string,
    @Query("q") query: unknown = "",
  ) {
    if (
      typeof query !== "string" ||
      query.length > 120 ||
      /[\0\p{Surrogate}]/u.test(query)
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      if (!(await dependencyEditor(db, workspace, project)))
        throw new NotFoundException();
      const { rows } = await db.query(
        `SELECT p.id,p.name,p.status FROM projects p
          WHERE p.workspace_id=$1 AND p.id<>$2
          AND (strpos(lower(p.name),lower($3))>0 OR strpos(lower(p.code),lower($3))>0)
          AND NOT EXISTS (SELECT FROM project_dependencies d
            WHERE d.workspace_id=p.workspace_id AND d.project_id=$2 AND d.prerequisite_id=p.id)
          ORDER BY lower(p.name),p.id LIMIT 21`,
        [workspace, project, query.trim()],
      );
      return { items: rows.slice(0, 20), more: rows.length > 20 };
    });
  }

  @Put(":id/dependencies/:prerequisite")
  @HttpCode(204)
  addDependency(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) project: string,
    @Param("prerequisite", ParseUUIDPipe) prerequisite: string,
  ) {
    return this.changeDependency(req, workspace, project, prerequisite, true);
  }

  @Delete(":id/dependencies/:prerequisite")
  @HttpCode(204)
  removeDependency(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) project: string,
    @Param("prerequisite", ParseUUIDPipe) prerequisite: string,
  ) {
    return this.changeDependency(req, workspace, project, prerequisite, false);
  }

  private changeDependency(
    req: Request,
    workspace: string,
    project: string,
    prerequisite: string,
    enabled: boolean,
  ) {
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      try {
        await db.query("SELECT change_project_dependency($1,$2,$3,$4)", [
          workspace,
          project,
          prerequisite,
          enabled,
        ]);
      } catch (reason) {
        if (reason instanceof Error && "code" in reason) {
          if (reason.code === "PT409")
            throw new ConflictException("Project dependency creates a cycle");
          if (reason.code === "PT404") throw new NotFoundException();
          if (reason.code === "42501") throw new ForbiddenException();
        }
        throw reason;
      }
    });
  }

  @Get(":id/overview") overview(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, user, modules) => {
        const result = await readProjectOverview(db, workspace, id, modules);
        if (!result) throw new NotFoundException();
        const totals = modules.finance
          ? await readProjectExpenseTotals(db, workspace, id, user)
          : { expenseTotals: [], claimTotals: [] };
        return { ...result, ...totals };
      },
    );
  }

  @Get(":id/tasks") tasks(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, _user, modules) => {
        if (!modules.tasks) throw new ForbiddenException();
        const result = await readProjectTasks(db, workspace, id);
        if (!result) throw new NotFoundException();
        return result;
      },
    );
  }

  @Get(":id/timeline") timeline(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("before") before?: unknown,
  ) {
    const cursor = timelineCursor(before);
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "projects",
      async (db, _user, modules) => {
        const result = await readProjectTimeline(
          db,
          workspace,
          id,
          modules,
          digest(token),
          cursor,
        );
        if (!result) throw new NotFoundException();
        return result;
      },
    );
  }

  @Get(":id/task-plan.csv") async exportTaskPlan(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const plan = await inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, _user, modules) => {
        if (!modules.tasks) throw new ForbiddenException();
        const report = await readProjectTaskPlan(db, workspace, id);
        if (!report) throw new NotFoundException();
        if ("tooLarge" in report)
          throw new PayloadTooLargeException(
            "Project task plan exceeds 10000 rows",
          );
        return report.csv;
      },
      { recordActivity: false },
    );
    res.set({
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="forma-project-${id.toLowerCase()}-task-plan.csv"`,
    });
    res.send(plan);
  }

  @Get(":id/report.json") async exportProjectReport(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const report = await inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, user, modules) => {
        const project = await readProjectDetails(db, workspace, id);
        const overview =
          project &&
          (await readProjectOverview(db, workspace, id, modules, true));
        if (!overview) throw new NotFoundException();
        const { resourceCount = 0, ...data } = overview;
        if (resourceCount > projectExportLimit)
          throw new PayloadTooLargeException(
            "Project report exceeds 10000 resources",
          );
        const remaining = projectExportLimit - resourceCount;
        const prerequisites = await readProjectPrerequisites(
          db,
          workspace,
          id,
          remaining + 1,
        );
        if (prerequisites.length > remaining)
          throw new PayloadTooLargeException(
            "Project report exceeds 10000 resources",
          );
        const totals = modules.finance
          ? await readProjectExpenseTotals(db, workspace, id, user)
          : { expenseTotals: [], claimTotals: [] };
        return {
          schema_version: 1,
          project,
          prerequisites,
          ...data,
          ...totals,
        };
      },
      { recordActivity: false },
    );
    res.set(
      "Content-Disposition",
      `attachment; filename="forma-project-${id.toLowerCase()}.json"`,
    );
    res.json(report);
  }

  @Put(":id/details") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: ProjectInput,
  ) {
    const {
      name,
      category,
      color,
      code,
      description,
      status,
      start,
      end,
      workspaceTeam,
      shape,
    } = projectFields(body, true);
    const version = body.version;
    if (
      typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1 ||
      version >= 2147483647 ||
      body.description === undefined ||
      body.status === undefined ||
      body.starts_on === undefined ||
      body.ends_on === undefined
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, user) => {
        const {
          rows: [result],
        } = await db
          .query(
            `UPDATE projects SET code=$3,name=$4,category=$5,color=$6,description=$7,status=$8,starts_on=$9,ends_on=$10,
               workspace_team_id=CASE WHEN $13 THEN $14::uuid ELSE workspace_team_id END,
               shape=CASE WHEN $15 THEN $16::text ELSE shape END
         WHERE workspace_id=$1 AND id=$2 AND details_version=$11 AND lead_id=$12 RETURNING details_version AS version`,
            [
              workspace,
              id,
              code,
              name,
              category,
              color,
              description,
              status,
              start,
              end,
              version,
              user,
              workspaceTeam !== undefined,
              workspaceTeam ?? null,
              shape !== undefined,
              shape ?? null,
            ],
          )
          .catch(projectWriteError);
        if (result) return result;
        const {
          rows: [current],
        } = await db.query(
          "SELECT lead_id FROM projects WHERE workspace_id=$1 AND id=$2",
          [workspace, id],
        );
        if (!current) throw new NotFoundException();
        if (current.lead_id !== user) throw new ForbiddenException();
        throw new ConflictException();
      },
    );
  }
}
