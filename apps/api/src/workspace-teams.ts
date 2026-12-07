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
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";
import { uuid } from "./creation.js";

function teamError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400") throw new BadRequestException("Invalid team");
    if (error.code === "PT404")
      throw new NotFoundException("Workspace department unavailable");
    if (error.code === "PT409")
      throw new ConflictException("Workspace team name or revision changed");
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
  }
  throw error;
}

function departmentError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409") throw new ConflictException(error.message);
    if (error.code === "PT400")
      throw new BadRequestException("Invalid department");
  }
  return teamError(error);
}

@Controller("workspaces/:workspace/teams")
export class WorkspaceTeamsController {
  @Get("departments") departments(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(session(req), workspace, "overview", async (db) => {
      if (
        !membershipAdminEnabled ||
        !(
          await db.query("SELECT manages_workspace_teams($1) AS allowed", [
            workspace,
          ])
        ).rows[0].allowed
      )
        throw new ForbiddenException();
      const { rows } = await db.query(
        `SELECT id,name,parent_id,revision FROM workspace_departments
         WHERE workspace_id=$1 ORDER BY name,id`,
        [workspace],
      );
      return rows;
    });
  }

  @Put("departments/:id") saveDepartment(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    body: { name?: unknown; parent_id?: unknown; revision?: unknown } | null,
  ) {
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const parent = body?.parent_id;
    const revision = body?.revision;
    if (
      !name ||
      name.length > 100 ||
      name.includes("\0") ||
      /\p{Surrogate}/u.test(name) ||
      (parent !== null && (typeof parent !== "string" || !uuid.test(parent))) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647
    )
      throw new BadRequestException("Invalid department");
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query(
            "SELECT save_workspace_department($1,$2,$3,$4,$5,$6) AS department",
            [workspace, digest(token), id, name, parent, revision],
          )
          .catch(departmentError);
        return rows[0].department;
      },
      { changeAccess: true },
    );
  }

  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("includeDepartments") includeDepartments: unknown,
  ) {
    if (
      includeDepartments !== undefined &&
      includeDepartments !== "true" &&
      includeDepartments !== "false"
    )
      throw new BadRequestException();
    const withDepartments = includeDepartments === "true";
    return inWorkspace(session(req), w, "overview", async (db) => {
      const canManage =
        membershipAdminEnabled &&
        (await db.query("SELECT manages_workspace_teams($1) AS allowed", [w]))
          .rows[0].allowed;
      if (withDepartments && !canManage) throw new ForbiddenException();
      const teams = (
        await db.query(
          `SELECT t.id,t.name,t.revision,
            ARRAY(SELECT m.user_id FROM workspace_team_members m
              WHERE m.workspace_id=t.workspace_id AND m.team_id=t.id ORDER BY m.user_id) AS members
            ${withDepartments ? ",d.department_id" : ""}
           FROM workspace_teams t
           ${withDepartments ? "LEFT JOIN workspace_team_departments d ON d.workspace_id=t.workspace_id AND d.team_id=t.id" : ""}
           WHERE t.workspace_id=$1 ORDER BY t.name,t.id`,
          [w],
        )
      ).rows;
      const people = canManage
        ? (
            await db.query(
              "SELECT i.id,i.name FROM identities i JOIN memberships m ON i.id=m.user_id WHERE m.workspace_id=$1 AND m.active AND i.enabled ORDER BY i.name,i.id",
              [w],
            )
          ).rows
        : [];
      if (!withDepartments) return { canManage, teams, people };
      const { rows: departments } = await db.query(
        "SELECT id,name FROM workspace_departments WHERE workspace_id=$1 ORDER BY name,id",
        [w],
      );
      return { canManage, teams, people, departments };
    });
  }
  @Put(":id") save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    body: {
      name: string;
      members: string[];
      revision: number;
      department_id?: unknown;
    },
  ) {
    const department = body?.department_id;
    if (
      typeof body?.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 100 ||
      body.name.includes("\u0000") ||
      !Array.isArray(body.members) ||
      body.members.length > 500 ||
      body.members.some((x) => typeof x !== "string" || !uuid.test(x)) ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 0 ||
      body.revision > 2147483647 ||
      (department !== undefined &&
        department !== null &&
        (typeof department !== "string" || !uuid.test(department)))
    )
      throw new BadRequestException();
    const token = session(req);
    return inWorkspace(
      token,
      w,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const values = [
          w,
          digest(token),
          id,
          body.name.trim(),
          body.members,
          body.revision,
        ];
        const { rows } = await db
          .query(
            department === undefined
              ? "SELECT save_workspace_team($1,$2,$3,$4,$5,$6) AS team"
              : "SELECT save_workspace_team($1,$2,$3,$4,$5,$6,$7,true) AS team",
            department === undefined ? values : [...values, department],
          )
          .catch(teamError);
        return rows[0].team;
      },
      { changeAccess: true },
    );
  }
}
