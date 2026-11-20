import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { uuid } from "./creation.js";
@Controller("workspaces/:workspace/teams")
export class WorkspaceTeamsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(session(req), w, "overview", async (db) => {
      const canManage = (
        await db.query("SELECT manages_workspace_teams($1) AS allowed", [w])
      ).rows[0].allowed;
      const teams = (
        await db.query(
          "SELECT t.id,t.name,t.revision,ARRAY(SELECT m.user_id FROM workspace_team_members m WHERE m.workspace_id=t.workspace_id AND m.team_id=t.id ORDER BY m.user_id) AS members FROM workspace_teams t WHERE t.workspace_id=$1 ORDER BY t.name,t.id",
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
      return { canManage, teams, people };
    });
  }
  @Put(":id") save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { name: string; members: string[]; revision: number },
  ) {
    if (
      typeof body?.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 100 ||
      !Array.isArray(body.members) ||
      body.members.length > 500 ||
      body.members.some((x) => typeof x !== "string" || !uuid.test(x)) ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 0
    )
      throw new BadRequestException();
    const name = body.name.trim(),
      members = [...new Set(body.members.map((x) => x.toLowerCase()))].sort();
    return inWorkspace(
      session(req),
      w,
      "overview",
      async (db, user) => {
        if (
          !(await db.query("SELECT 1 WHERE manages_workspace_teams($1)", [w]))
            .rowCount
        )
          throw new ForbiddenException();
        const current = (
          await db.query(
            "SELECT t.name,t.revision,ARRAY(SELECT m.user_id FROM workspace_team_members m WHERE m.workspace_id=t.workspace_id AND m.team_id=t.id ORDER BY m.user_id) AS members FROM workspace_teams t WHERE workspace_id=$1 AND id=$2",
            [w, id],
          )
        ).rows[0];
        if (
          current?.name === name &&
          JSON.stringify(current.members) === JSON.stringify(members)
        )
          return { id, ...current };
        if (
          current &&
          members.includes(user) &&
          !current.members.includes(user)
        )
          throw new ForbiddenException();
        if ((current?.revision ?? 0) !== body.revision)
          throw new ConflictException();
        if (
          (
            await db.query(
              "SELECT 1 FROM workspace_teams WHERE workspace_id=$1 AND name=$2 AND id<>$3",
              [w, name, id],
            )
          ).rowCount
        )
          throw new ConflictException();
        if (
          (
            await db.query(
              "SELECT m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=ANY($2::uuid[]) AND m.active AND i.enabled",
              [w, members],
            )
          ).rowCount !== members.length
        )
          throw new BadRequestException();
        const revision = body.revision + 1;
        await db.query(
          "INSERT INTO workspace_teams(workspace_id,id,name,revision) VALUES($1,$2,$3,$4) ON CONFLICT(workspace_id,id) DO UPDATE SET name=excluded.name,revision=excluded.revision",
          [w, id, name, revision],
        );
        await db.query(
          "DELETE FROM workspace_team_members WHERE workspace_id=$1 AND team_id=$2",
          [w, id],
        );
        await db.query(
          "INSERT INTO workspace_team_members SELECT $1,$2,unnest($3::uuid[])",
          [w, id, members],
        );
        await db.query(
          "INSERT INTO workspace_team_events(workspace_id,team_id,revision,actor_id,name,members) VALUES($1,$2,$3,$4,$5,$6)",
          [w, id, revision, user, name, members],
        );
        return { id, name, members, revision };
      },
      { changeAccess: true },
    );
  }
}
