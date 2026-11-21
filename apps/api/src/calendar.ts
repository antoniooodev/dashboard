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

interface ScheduleInput {
  kind?: unknown;
  event_day?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  time_zone?: unknown;
}

function utcInstant(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.000)?Z$/.test(
      value,
    )
  )
    throw new BadRequestException();
  civilDay(value.slice(0, 10));
  return new Date(value).toISOString();
}

function scheduleInput(body: ScheduleInput) {
  if (body.kind === "timed") {
    const start = utcInstant(body.starts_at),
      end = utcInstant(body.ends_at),
      zone = field(body, "time_zone", 80);
    if (
      body.event_day !== undefined ||
      end <= start ||
      !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)
    )
      throw new BadRequestException();
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
    } catch {
      throw new BadRequestException();
    }
    return { day: null, start, end, zone };
  }
  if (
    (body.kind !== undefined && body.kind !== "all_day") ||
    body.starts_at !== undefined ||
    body.ends_at !== undefined ||
    body.time_zone !== undefined
  )
    throw new BadRequestException();
  return { day: civilDay(body.event_day), start: null, end: null, zone: null };
}

async function checkTimeZone(db: PoolClient, zone: string | null) {
  if (
    zone &&
    !(await db.query("SELECT 1 FROM pg_timezone_names WHERE name=$1", [zone]))
      .rowCount
  )
    throw new BadRequestException();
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
  if (typeof value !== "string" || value.length > 2000 || value.includes("\0"))
    throw new BadRequestException();
  return value.trim();
}

function eventParticipants(value: unknown, project: string | null) {
  if (value === undefined) return null;
  if (!project || !Array.isArray(value)) throw new BadRequestException();
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id !== "string" || !uuid.test(id))
      throw new BadRequestException();
    ids.add(id.toLowerCase());
  }
  if (ids.size !== value.length) throw new BadRequestException();
  return ids;
}

async function requireProjectManager(
  db: PoolClient,
  workspace: string,
  project: string,
) {
  const { rows } = await db.query(
    "SELECT project_manager(workspace_id,id) AS manages FROM projects WHERE workspace_id=$1 AND id=$2",
    [workspace, project],
  );
  if (!rows.length) throw new NotFoundException();
  if (!rows[0].manages) throw new ForbiddenException();
}

// RSVP and event changes must observe the same schedule even for ordinary invitees.
async function lockEvent(db: PoolClient, workspace: string, id: string) {
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text || $2::uuid::text, 7342))",
    [workspace, id],
  );
}

const eventFields =
  "id,title,description,project_id,event_day,last_day,starts_at,ends_at,time_zone,cancelled,event_version,response,version,visibility,can_edit";
const activeProjectRoster = `FROM project_members pm
  JOIN identities i ON i.id=pm.user_id AND i.enabled
  WHERE pm.workspace_id=$1 AND pm.project_id=$2 AND active_workspace_member(pm.user_id,pm.workspace_id)`;

@Controller("workspaces/:workspace/calendar")
export class CalendarController {
  @Get("reminders") reminders(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) => {
        const { rows } = await db.query(
          `SELECT id,title,event_day,starts_at,ends_at,time_zone FROM calendar_entries
         WHERE workspace_id=$1 AND NOT cancelled AND response='accepted'
           AND coalesce((SELECT event_reminders FROM profile_preferences WHERE user_id=app_user_id()),true)
           AND starts_at>now() AND starts_at<=now()+interval '15 minutes'
         ORDER BY starts_at,id`,
          [workspace],
        );
        return rows;
      },
      { recordActivity: false },
    );
  }

  @Get("notifications") notifications(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("before") before?: string,
  ) {
    if (
      before !== undefined &&
      (typeof before !== "string" || !uuid.test(before))
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      const { rows } = await db.query(
        `SELECT n.id,n.event_id,n.revision,n.kind,n.occurred_at,e.title,e.event_day,
          n.revision<=e.read_revision AS is_read
         FROM calendar_notices n JOIN calendar_entries e ON e.workspace_id=n.workspace_id AND e.id=n.event_id
         WHERE n.workspace_id=$1 AND ($2::uuid IS NULL OR n.position < (
           SELECT position FROM calendar_notices WHERE workspace_id=$1 AND id=$2
         )) ORDER BY n.position DESC LIMIT 31`,
        [workspace, before ?? null],
      );
      return {
        items: rows.slice(0, 30),
        next: rows.length > 30 ? rows[29].id : null,
      };
    });
  }

  @Put("notifications/:id/read") readNotification(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        const result = await db.query(
          `UPDATE calendar_invitations i SET read_revision=greatest(i.read_revision,n.revision)
          FROM calendar_notices n WHERE n.workspace_id=$1 AND n.id=$2 AND i.workspace_id=n.workspace_id
          AND i.event_id=n.event_id AND i.user_id=$3 RETURNING i.read_revision`,
          [workspace, id, user],
        );
        if (!result.rowCount) throw new NotFoundException();
        return result.rows[0];
      },
    );
  }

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
             AND event_day <= $3 AND last_day >= $2 ORDER BY event_day,starts_at NULLS FIRST,title,id`,
            [workspace, start, end],
          )
        ).rows,
    );
  }

  @Get("projects/:project/participants") participants(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await requireProjectManager(db, workspace, project);
        const { rows } = await db.query(
          `SELECT pm.user_id AS id,i.name,pm.user_id=$3 AS organizer
         ${activeProjectRoster} ORDER BY i.name,pm.user_id`,
          [workspace, project, user],
        );
        return rows;
      },
    );
  }

  @Post("events") create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    body: ScheduleInput & {
      description?: unknown;
      participant_ids?: unknown;
      project_id?: unknown;
      visibility?: unknown;
    },
  ) {
    const title = field(body, "title", 160);
    const visibility =
      body.visibility === undefined ? "project" : body.visibility;
    if (
      title.includes("\0") ||
      (visibility !== "project" && visibility !== "workspace")
    )
      throw new BadRequestException();
    const project =
      visibility === "project" ? field(body, "project_id", 36) : null;
    if (project ? !uuid.test(project) : body.project_id != null)
      throw new BadRequestException();
    const participants = eventParticipants(body.participant_ids, project);
    const schedule = scheduleInput(body);
    const description = eventDescription(
      body?.description === undefined ? "" : body.description,
    );
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        if (project) {
          await requireProjectManager(db, workspace, project);
        } else if (
          !(
            await db.query("SELECT 1 WHERE can_publish_workspace_event($1)", [
              workspace,
            ])
          ).rowCount
        ) {
          throw new ForbiddenException();
        }
        await checkTimeZone(db, schedule.zone);
        const fingerprint =
          schedule.day !== null
            ? [project ?? "workspace", title, schedule.day]
            : [
                project ?? "workspace",
                title,
                "timed",
                schedule.start,
                schedule.end,
                schedule.zone,
              ];
        if (description) fingerprint.push(description);
        const invitees = participants
          ? [...participants.add(user)].sort()
          : null;
        if (invitees)
          fingerprint.push("participants", JSON.stringify(invitees));
        const { id, replay } = await reserveCreation(
          db,
          workspace,
          user,
          "calendar_event",
          req.get("idempotency-key"),
          fingerprint,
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
          "INSERT INTO calendar_events(workspace_id,project_id,id,organizer_id,title,event_day,description,starts_at,ends_at,time_zone) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
          [
            workspace,
            project,
            id,
            user,
            title,
            schedule.day,
            description,
            schedule.start,
            schedule.end,
            schedule.zone,
          ],
        );
        if (project) {
          const { rowCount } = await db.query(
            `INSERT INTO calendar_invitations(workspace_id,project_id,event_id,user_id)
             SELECT pm.workspace_id,pm.project_id,$3,pm.user_id ${activeProjectRoster}
             AND ($4::uuid[] IS NULL OR pm.user_id=ANY($4))`,
            [workspace, project, id, invitees],
          );
          if (invitees && rowCount !== invitees.length)
            throw new BadRequestException("Invalid project participants");
        } else
          await db.query(
            `INSERT INTO calendar_invitations(workspace_id,project_id,event_id,user_id)
             SELECT m.workspace_id,NULL,$2,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id AND i.enabled
             WHERE m.workspace_id=$1 AND m.active AND active_workspace_member(m.user_id,m.workspace_id)`,
            [workspace, id],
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
    body: ScheduleInput & {
      version?: unknown;
      cancelled?: unknown;
      description?: unknown;
      title?: unknown;
      visibility?: unknown;
    },
  ) {
    const version = expectedVersion(body?.version);
    const cancel = body.cancelled === true;
    if (
      body.cancelled !== undefined &&
      (!cancel ||
        body.title !== undefined ||
        body.event_day !== undefined ||
        body.description !== undefined ||
        body.kind !== undefined ||
        body.starts_at !== undefined ||
        body.ends_at !== undefined ||
        body.time_zone !== undefined)
    )
      throw new BadRequestException();
    const title = cancel ? null : field(body, "title", 160);
    if (title?.includes("\0")) throw new BadRequestException();
    const schedule = cancel ? null : scheduleInput(body);
    const description = cancel ? null : eventDescription(body.description);

    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      await lockEvent(db, workspace, id);
      const {
        rows: [event],
      } = await db.query(
        "SELECT title,description,event_day,starts_at,ends_at,time_zone,cancelled,event_version,visibility,can_edit FROM calendar_entries WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!event) throw new NotFoundException();
      if (!event.can_edit) throw new ForbiddenException();
      if (body.visibility !== undefined && body.visibility !== event.visibility)
        throw new BadRequestException();
      if (schedule && event.starts_at && body.kind === undefined)
        throw new BadRequestException();
      await checkTimeZone(db, schedule?.zone ?? null);
      if (
        (cancel && event.cancelled) ||
        (!cancel &&
          !event.cancelled &&
          event.title === title &&
          event.description === description &&
          schedule &&
          (schedule.day === null || event.event_day === schedule.day) &&
          (event.starts_at?.toISOString() ?? null) === schedule.start &&
          (event.ends_at?.toISOString() ?? null) === schedule.end &&
          event.time_zone === schedule.zone)
      )
        return { version: event.event_version };
      if (event.cancelled || event.event_version !== version)
        throw new ConflictException();
      const result = schedule
        ? await db.query(
            `UPDATE calendar_events SET title=$4,description=$5,event_day=$6,starts_at=$7,ends_at=$8,time_zone=$9
         WHERE workspace_id=$1 AND id=$2 AND revision=$3 RETURNING revision AS version`,
            [
              workspace,
              id,
              version,
              title,
              description,
              schedule.day,
              schedule.start,
              schedule.end,
              schedule.zone,
            ],
          )
        : await db.query(
            "UPDATE calendar_events SET cancelled=true WHERE workspace_id=$1 AND id=$2 AND revision=$3 RETURNING revision AS version",
            [workspace, id, version],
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
          `SELECT event_version FROM calendar_entries WHERE workspace_id=$1 AND id=$2 AND read_revision IS NOT NULL
             AND calendar_notices_enabled()`,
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
          "SELECT response,version,cancelled FROM calendar_entries WHERE workspace_id=$1 AND id=$2 AND response IS NOT NULL",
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
