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
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { inWorkspace } from "./database.js";
import { field, reserveCreation, uuid } from "./creation.js";
import { session } from "./identity.js";

function civilDay(value: unknown) {
  if (typeof value !== "string" || !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException();
  const instant = new Date(value + "T00:00:00Z");
  if (
    !Number.isFinite(+instant) ||
    instant.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException();
  return value;
}

@Controller("workspaces/:workspace/calendar")
export class CalendarController {
  @Get("events") list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") from: string,
    @Query("to") to: string,
  ) {
    const start = civilDay(from),
      end = civilDay(to);
    if (end < start || Date.parse(end) - Date.parse(start) > 41 * 86400000)
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) =>
        (
          await db.query(
            `SELECT e.id,e.title,e.project_id,e.event_day,i.response,i.version FROM calendar_events e
       JOIN calendar_invitations i ON i.workspace_id=e.workspace_id AND i.event_id=e.id AND i.user_id=$2
       WHERE e.workspace_id=$1 AND e.event_day BETWEEN $3 AND $4 ORDER BY e.event_day,e.title,e.id`,
            [workspace, user, start, end],
          )
        ).rows,
    );
  }

  @Post("events") create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const title = field(body, "title", 160),
      project = field(body, "project_id", 36),
      day = civilDay(field(body, "event_day", 10));
    if (!uuid.test(project)) throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        const { rows } = await db.query(
          "SELECT project_manager(workspace_id,id) AS manages FROM projects WHERE workspace_id=$1 AND id=$2",
          [workspace, project],
        );
        if (!rows.length) throw new NotFoundException();
        if (!rows[0].manages) throw new ForbiddenException();
        const { id, replay } = await reserveCreation(
          db,
          workspace,
          user,
          "calendar_event",
          req.get("idempotency-key"),
          [project, title, day],
        );
        if (replay) {
          const visible = await db.query(
            "SELECT 1 FROM calendar_events WHERE workspace_id=$1 AND id=$2",
            [workspace, id],
          );
          if (!visible.rowCount) throw new NotFoundException();
          return { id };
        }

        await db.query(
          "INSERT INTO calendar_events(workspace_id,project_id,id,organizer_id,title,event_day) VALUES($1,$2,$3,$4,$5,$6)",
          [workspace, project, id, user, title, day],
        );
        await db.query(
          `INSERT INTO calendar_invitations(workspace_id,project_id,event_id,user_id)
             SELECT pm.workspace_id,pm.project_id,$3,pm.user_id FROM project_members pm
             JOIN identities i ON i.id=pm.user_id AND i.enabled
             WHERE pm.workspace_id=$1 AND pm.project_id=$2 AND active_workspace_member(pm.user_id,pm.workspace_id)`,
          [workspace, project, id],
        );
        return { id };
      },
    );
  }

  @Put("events/:id/rsvp") respond(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { response?: string; version?: number },
  ) {
    const response = body?.response,
      version = body?.version;
    if (
      !response ||
      !["accepted", "declined", "tentative"].includes(response) ||
      !Number.isSafeInteger(version) ||
      Number(version) < 1 ||
      Number(version) > 2147483646
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        const args = [workspace, id, user];
        const { rows } = await db.query(
          "SELECT response,version FROM calendar_invitations WHERE workspace_id=$1 AND event_id=$2 AND user_id=$3 FOR UPDATE",
          args,
        );
        if (!rows.length) throw new NotFoundException();
        if (rows[0].response === response) return rows[0];
        if (rows[0].version !== version) throw new ConflictException();
        return (
          await db.query(
            "UPDATE calendar_invitations SET response=$4,version=version+1 WHERE workspace_id=$1 AND event_id=$2 AND user_id=$3 RETURNING response,version",
            [...args, response],
          )
        ).rows[0];
      },
    );
  }
}
