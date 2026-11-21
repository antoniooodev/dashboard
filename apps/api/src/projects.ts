import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { field, reserveCreation } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { readProjectOverview } from "./project-overview.js";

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
  version?: unknown;
};

function projectFields(body: ProjectInput, editing = false) {
  const name = field(body, "name", 100);
  const category = field(body, "category", 60);
  const color = field(body, "color", 12);
  const description = body.description === undefined ? "" : body.description;
  const status = body.status === undefined ? "active" : body.status;
  const code = typeof body.code === "string" ? body.code.trim() : null;
  const start = date(body.starts_on);
  const end = date(body.ends_on);
  if (
    !["violet", "teal", "blue", "amber"].includes(color) ||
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
  };
}

function projectWriteError(error: unknown): never {
  if (
    error &&
    typeof error === "object" &&
    "constraint" in error &&
    error.constraint === "project_workspace_code"
  )
    throw new ConflictException("Project code already in use");
  throw error;
}

@Controller("workspaces/:workspace/projects")
export class ProjectsController {
  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: ProjectInput,
  ) {
    const { name, category, color, code, description, status, start, end } =
      projectFields(body);
    const fingerprint = [name, category, color];
    if (code || description || status !== "active" || start || end)
      fingerprint.push(
        JSON.stringify({ code, description, status, start, end }),
      );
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
        if (!replay)
          await db
            .query(
              "INSERT INTO projects(workspace_id,id,name,category,color,code,description,status,starts_on,ends_on) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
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
              ],
            )
            .catch(projectWriteError);
        return { id };
      },
    );
  }

  @Get(":id/details") details(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "projects", async (db) => {
      const {
        rows: [result],
      } = await db.query(
        `SELECT p.id,p.code,p.name,p.category,p.color,p.description,p.status,p.starts_on,p.ends_on,
          p.details_version AS version,i.name AS lead_name,coalesce(p.lead_id=app_user_id(),false) AS can_edit
         FROM projects p LEFT JOIN identities i ON i.id=p.lead_id WHERE p.workspace_id=$1 AND p.id=$2`,
        [workspace, id],
      );
      if (!result) throw new NotFoundException();
      return result;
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
      async (db, _user, modules) => {
        const result = await readProjectOverview(db, workspace, id, modules);
        if (!result) throw new NotFoundException();
        return result;
      },
    );
  }

  @Put(":id/details") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: ProjectInput,
  ) {
    const { name, category, color, code, description, status, start, end } =
      projectFields(body, true);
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
            `UPDATE projects SET code=$3,name=$4,category=$5,color=$6,description=$7,status=$8,starts_on=$9,ends_on=$10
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
