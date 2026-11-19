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
import type { PoolClient } from "pg";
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

function expectedVersion(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 1 ||
    value >= 2147483647
  )
    throw new BadRequestException();
  return value;
}

function eventDescription(value: unknown) {
  if (typeof value !== "string" || value.length > 2000)
    throw new BadRequestException();
  return value.trim();
}

// RSVP and event changes must observe the same schedule even for ordinary invitees.
async function lockEvent(db: PoolClient, workspace: string, id: string) {
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text, 7342))",
    [workspace, id],
  );
}

const eventFields =
  "id,title,description,project_id,event_day,cancelled,event_version,response,version";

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
      async (db) =>
        (
          await db.query(
            `SELECT ${eventFields} FROM calendar_entries WHERE workspace_id=$1
             AND event_day BETWEEN $2 AND $3 ORDER BY event_day,title,id`,
            [workspace, start, end],
          )
        ).rows,
    );
  }

  @Post("events") create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { description?: unknown },
  ) {
    const title = field(body, "title", 160),
      project = field(body, "project_id", 36),
      day = civilDay(field(body, "event_day", 10));
    const description = eventDescription(
      body?.description === undefined ? "" : body.description,
    );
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
          description
            ? [project, title, day, description]
            : [project, title, day],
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
          "INSERT INTO calendar_events(workspace_id,project_id,id,organizer_id,title,event_day,description) VALUES($1,$2,$3,$4,$5,$6,$7)",
          [workspace, project, id, user, title, day, description],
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

  @Get("events/:id") detail(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      const { rows } = await db.query(
        `SELECT ${eventFields} FROM calendar_entries WHERE workspace_id=$1 AND id=$2`,
        [workspace, id],
      );
      if (!rows.length) throw new NotFoundException();
      return rows[0];
    });
  }

  @Put("events/:id") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    body: {
      version?: unknown;
      cancelled?: unknown;
      description?: unknown;
      title?: unknown;
      event_day?: unknown;
    },
  ) {
    const version = expectedVersion(body?.version);
    const cancel = body.cancelled === true;
    if (
      body.cancelled !== undefined &&
      (!cancel ||
        body.title !== undefined ||
        body.event_day !== undefined ||
        body.description !== undefined)
    )
      throw new BadRequestException();
    const title = cancel ? null : field(body, "title", 160);
    const day = cancel ? null : civilDay(body.event_day);
    const description = cancel ? null : eventDescription(body.description);

    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      await lockEvent(db, workspace, id);
      const {
        rows: [event],
      } = await db.query(
        "SELECT title,description,event_day,cancelled,event_version,project_manager(workspace_id,project_id) AS manages FROM calendar_entries WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!event) throw new NotFoundException();
      if (!event.manages) throw new ForbiddenException();
      if (
        (cancel && event.cancelled) ||
        (!cancel &&
          !event.cancelled &&
          event.title === title &&
          event.description === description &&
          event.event_day === day)
      )
        return { version: event.event_version };
      if (event.cancelled || event.event_version !== version)
        throw new ConflictException();
      const result = await db.query(
        `UPDATE calendar_events SET cancelled=$3,title=coalesce($4,title),event_day=coalesce($5,event_day),description=coalesce($6,description)
         WHERE workspace_id=$1 AND id=$2 AND revision=$7 RETURNING revision AS version`,
        [workspace, id, cancel, title, day, description, version],
      );
      if (!result.rowCount) throw new ConflictException();
      return result.rows[0];
    });
  }

  @Put("events/:id/read") acknowledge(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version?: unknown },
  ) {
    const version = expectedVersion(body?.version);
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await lockEvent(db, workspace, id);
        const {
          rows: [event],
        } = await db.query(
          "SELECT event_version FROM calendar_entries WHERE workspace_id=$1 AND id=$2",
          [workspace, id],
        );
        if (!event) throw new NotFoundException();
        if (event.event_version !== version) throw new ConflictException();
        await db.query(
          "UPDATE calendar_invitations SET read_revision=$4 WHERE workspace_id=$1 AND event_id=$2 AND user_id=$3 AND read_revision<$4",
          [workspace, id, user, version],
        );
        return { version };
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
      version = expectedVersion(body?.version);
    if (!response || !["accepted", "declined", "tentative"].includes(response))
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await lockEvent(db, workspace, id);
        const args = [workspace, id, user];
        const { rows } = await db.query(
          "SELECT response,version,cancelled FROM calendar_entries WHERE workspace_id=$1 AND id=$2",
          [workspace, id],
        );
        if (!rows.length) throw new NotFoundException();
        if (rows[0].cancelled) throw new ConflictException();
        if (rows[0].response === response)
          return { response, version: rows[0].version };
        if (rows[0].version !== version) throw new ConflictException();
        await db.query(
          "UPDATE calendar_invitations SET response=$4,version=version+1 WHERE workspace_id=$1 AND event_id=$2 AND user_id=$3",
          [...args, response],
        );
        return { response, version: version + 1 };
      },
    );
  }
}
