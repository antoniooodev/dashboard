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
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

type TeamRole = "member" | "delegate" | "removed";
const validVersion = (v: unknown) =>
  typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 2147483647;

async function manager(db: PoolClient, w: string, p: string) {
  const { rows } = await db.query(
    "SELECT lead_id,project_manager(workspace_id,id) AS managed FROM projects WHERE workspace_id=$1 AND id=$2",
    [w, p],
  );
  if (!rows.length) throw new NotFoundException();
  if (!rows[0].managed) throw new ForbiddenException();
  return rows[0].lead_id as string;
}

@Controller("workspaces/:workspace")
export class CollaborationController {
  @Get("projects/:project/team") team(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("project", ParseUUIDPipe) p: string,
  ) {
    return inWorkspace(session(req), w, "projects", async (db, user) => {
      const lead = await manager(db, w, p);
      const { rows: people } = await db.query(
        `SELECT i.id,i.name,(m.active AND i.enabled) AS active, CASE
          WHEN i.id=$3 THEN 'lead'
          WHEN pm.user_id IS NULL THEN 'outside'
          ELSE coalesce(e.role,'member') END AS role
         FROM memberships m JOIN identities i ON i.id=m.user_id
         LEFT JOIN project_members pm ON pm.workspace_id=m.workspace_id AND pm.project_id=$2 AND pm.user_id=i.id
         LEFT JOIN LATERAL (SELECT role FROM project_team_events WHERE workspace_id=$1 AND project_id=$2 AND member_id=i.id ORDER BY revision DESC LIMIT 1) e ON true
         WHERE m.workspace_id=$1 AND ((m.active AND i.enabled) OR pm.user_id IS NOT NULL)
         ORDER BY i.name,i.id`,
        [w, p, lead],
      );
      const { rows: tasks } = await db.query(
        "SELECT id,title,version,assignee_id FROM tasks WHERE workspace_id=$1 AND project_id=$2 AND shared ORDER BY title,id",
        [w, p],
      );
      const { rows: changes } = await db.query(
        "SELECT revision,actor_id,member_id,previous_role,role,occurred_at FROM project_team_events WHERE workspace_id=$1 AND project_id=$2 ORDER BY revision DESC LIMIT 20",
        [w, p],
      );
      return {
        lead: lead === user,
        people,
        tasks,
        changes,
        version: changes[0]?.revision ?? 0,
      };
    });
  }

  @Put("projects/:project/members/:member") membership(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("project", ParseUUIDPipe) p: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Body() body: { role?: TeamRole; version?: number },
  ) {
    if (
      !validVersion(body?.version) ||
      !["member", "delegate", "removed"].includes(body?.role ?? "")
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "projects",
      async (db, user) => {
        const lead = await manager(db, w, p);
        if (member.toLowerCase() === lead) throw new ForbiddenException();
        const {
          rows: [state],
        } = await db.query(
          `SELECT (SELECT coalesce(max(revision),0) FROM project_team_events WHERE workspace_id=$1 AND project_id=$2) AS version,
         EXISTS(SELECT 1 FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3) AS present,
         (SELECT role FROM project_team_events WHERE workspace_id=$1 AND project_id=$2 AND member_id=$3 ORDER BY revision DESC LIMIT 1) AS role`,
          [w, p, member],
        );
        const previous: TeamRole = state.present
          ? (state.role ?? "member")
          : "removed";
        if (
          (body.role === "delegate" || previous === "delegate") &&
          user !== lead
        )
          throw new ForbiddenException();
        if (
          body.role !== "removed" &&
          !(
            await db.query(
              "SELECT 1 FROM identities WHERE id=$1 AND enabled AND active_workspace_member($1,$2)",
              [member, w],
            )
          ).rowCount
        )
          throw new NotFoundException();
        if (state.version !== body.version) throw new ConflictException();
        if (body.role === previous) return { version: state.version };
        if (!state.present)
          await db.query("INSERT INTO project_members VALUES($1,$2,$3)", [
            w,
            p,
            member,
          ]);
        if (previous === "delegate")
          await db.query(
            "DELETE FROM project_delegates WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
            [w, p, member],
          );
        if (body.role === "delegate")
          await db.query("INSERT INTO project_delegates VALUES($1,$2,$3)", [
            w,
            p,
            member,
          ]);
        if (body.role === "removed")
          await db.query(
            "DELETE FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
            [w, p, member],
          );
        const version = state.version + 1;
        await db.query(
          "INSERT INTO project_team_events(workspace_id,project_id,revision,actor_id,member_id,previous_role,role) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [w, p, version, user, member, previous, body.role],
        );
        return { version };
      },
      { changeAccess: true },
    );
  }

  @Put("tasks/:id/share") share(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version?: number },
  ) {
    if (!validVersion(body?.version)) throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "tasks",
      async (db, user) => {
        const {
          rows: [task],
        } = await db.query(
          "SELECT project_id,version,shared FROM tasks WHERE workspace_id=$1 AND id=$2 AND owner_id=$3",
          [w, id, user],
        );
        if (!task) throw new NotFoundException();
        if (
          !(
            await db.query(
              "SELECT 1 FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
              [w, task.project_id, user],
            )
          ).rowCount
        )
          throw new ForbiddenException();
        if (task.version !== body.version || task.shared)
          throw new ConflictException();
        const result = await db.query(
          "UPDATE tasks SET shared=true,assignee_id=$3 WHERE workspace_id=$1 AND id=$2 RETURNING version",
          [w, id, user],
        );
        return result.rows[0];
      },
      { changeAccess: true },
    );
  }

  @Put("projects/:project/assignments/:id") assign(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("project", ParseUUIDPipe) p: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { assignee_id?: string; version?: number },
  ) {
    const target = body?.assignee_id;
    if (
      !validVersion(body?.version) ||
      typeof target !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target)
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "tasks",
      async (db) => {
        await manager(db, w, p);
        const {
          rows: [task],
        } = await db.query(
          "SELECT version,assignee_id FROM tasks WHERE workspace_id=$1 AND project_id=$2 AND id=$3 AND shared",
          [w, p, id],
        );
        if (!task) throw new NotFoundException();
        if (task.version !== body.version) throw new ConflictException();
        if (
          !(
            await db.query(
              `SELECT 1 FROM project_members pm JOIN identities i ON i.id=pm.user_id
        WHERE pm.workspace_id=$1 AND pm.project_id=$2 AND pm.user_id=$3 AND i.enabled AND active_workspace_member($3,$1)`,
              [w, p, target],
            )
          ).rowCount
        )
          throw new NotFoundException();
        if (task.assignee_id === target) return { version: task.version };
        return (
          await db.query(
            "UPDATE tasks SET assignee_id=$3 WHERE workspace_id=$1 AND id=$2 RETURNING version",
            [w, id, target],
          )
        ).rows[0];
      },
      { changeAccess: true },
    );
  }
}
