import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
  Res,
} from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Request, Response } from "express";
import { digest, inWorkspace } from "./database.js";
import { field, reserveCreation, uuid } from "./creation.js";
import { expandCalendarSeries, recurrenceRule } from "./calendar-recurrence.js";
import { exportCalendar } from "./calendar-export.js";
import { importCalendar } from "./calendar-import.js";
import { visibleProviderEvents } from "./calendar-provider-sync.js";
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

export function calendarRange(from: unknown, to: unknown) {
  const start = civilDay(from);
  const end = civilDay(to);
  if (end < start || Date.parse(end) - Date.parse(start) > 41 * 86400000)
    throw new BadRequestException();
  return [start, end];
}

interface ScheduleInput {
  kind?: unknown;
  event_day?: unknown;
  last_day?: unknown;
  starts_at?: unknown;
  ends_at?: unknown;
  time_zone?: unknown;
}

export function utcInstant(value: unknown) {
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
      body.last_day !== undefined ||
      end <= start ||
      !/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(zone)
    )
      throw new BadRequestException();
    try {
      new Intl.DateTimeFormat("en", { timeZone: zone });
    } catch {
      throw new BadRequestException();
    }
    return { day: null, lastDay: null, start, end, zone };
  }
  if (
    (body.kind !== undefined && body.kind !== "all_day") ||
    body.starts_at !== undefined ||
    body.ends_at !== undefined ||
    body.time_zone !== undefined
  )
    throw new BadRequestException();
  const day = civilDay(body.event_day);
  const lastDay = body.last_day === undefined ? day : civilDay(body.last_day);
  if (lastDay < day) throw new BadRequestException();
  return {
    day,
    lastDay: lastDay === day ? null : lastDay,
    start: null,
    end: null,
    zone: null,
  };
}

async function checkTimeZone(db: PoolClient, zone: string | null) {
  if (
    zone &&
    !(await db.query("SELECT 1 FROM pg_timezone_names WHERE name=$1", [zone]))
      .rowCount
  )
    throw new BadRequestException();
}

export function expectedVersion(value: unknown) {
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

function eventParticipants(value: unknown, allowed: boolean) {
  if (value === undefined) return null;
  if (!allowed || !Array.isArray(value)) throw new BadRequestException();
  const ids = new Set<string>();
  for (const id of value) {
    if (typeof id !== "string" || !uuid.test(id))
      throw new BadRequestException();
    ids.add(id.toLowerCase());
  }
  if (ids.size !== value.length) throw new BadRequestException();
  return ids;
}

type AvailabilityDraft = ScheduleInput & {
  recurrence?: unknown;
  exclude_event_id?: unknown;
  participant_ids?: unknown;
};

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
  "id,title,description,project_id,event_day,last_day,starts_at,ends_at,time_zone,cancelled,event_version,response,rsvp_version AS version,meeting_id,visibility,can_edit,can_manage_participants,series_id,series_ordinal,series_size,series_original_day";

function calendarEventPayload({
  meeting_id,
  series_id,
  series_ordinal,
  series_size,
  series_original_day,
  ...event
}: Record<string, unknown>) {
  return {
    ...event,
    ...(typeof meeting_id === "string" && { meeting_id }),
    ...(typeof series_id === "string" && {
      series_id,
      series_ordinal,
      series_size,
      series_original_day,
    }),
  };
}
const activeProjectRoster = `FROM project_members pm
  JOIN identities i ON i.id=pm.user_id AND i.enabled
  WHERE pm.workspace_id=$1 AND pm.project_id=$2 AND active_workspace_member(pm.user_id,pm.workspace_id)`;

async function invitationCommand<T>(command: () => Promise<T>) {
  try {
    return await command();
  } catch (error) {
    if (error && typeof error === "object" && "code" in error) {
      if (error.code === "PT400")
        throw new BadRequestException("Invalid calendar participants");
      if (error.code === "42501") throw new ForbiddenException();
      if (error.code === "PT404") throw new NotFoundException();
      if (error.code === "PT409") throw new ConflictException();
    }
    throw error;
  }
}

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
         LEFT JOIN profile_preferences p ON p.user_id=app_user_id()
         WHERE workspace_id=$1 AND NOT cancelled AND (response='accepted' OR visibility='personal')
           AND coalesce(p.event_reminders,true)
           AND (p.event_quiet_start IS NULL OR NOT CASE WHEN p.event_quiet_start<p.event_quiet_end
             THEN localtime>=p.event_quiet_start AND localtime<p.event_quiet_end
             ELSE localtime>=p.event_quiet_start OR localtime<p.event_quiet_end END)
           AND starts_at>now() AND starts_at<=now()+make_interval(mins=>coalesce(p.event_reminder_minutes,15))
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
        `SELECT n.id,n.event_id,n.revision,CASE WHEN n.revision=e.invited_revision THEN 'invitation' ELSE n.kind END AS kind,n.occurred_at,e.title,e.event_day,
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
    const [start, end] = calendarRange(from, to);
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      const events = (
        await db.query(
          `SELECT ${eventFields} FROM calendar_entries WHERE workspace_id=$1
             AND event_day <= $3 AND last_day >= $2 ORDER BY event_day,starts_at NULLS FIRST,title,id`,
          [workspace, start, end],
        )
      ).rows.map(calendarEventPayload);
      const imported = await visibleProviderEvents(db, workspace, start, end);
      if (!imported.length) return events;
      return [...events, ...imported].sort(
        (left, right) =>
          left.event_day.localeCompare(right.event_day) ||
          Number(Boolean(left.starts_at)) - Number(Boolean(right.starts_at)) ||
          (left.starts_at && right.starts_at
            ? new Date(left.starts_at).getTime() -
              new Date(right.starts_at).getTime()
            : 0) ||
          left.title.localeCompare(right.title) ||
          left.id.localeCompare(right.id),
      );
    });
  }

  @Get("export.ics") async export(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
    @Query("visibility") visibility: unknown,
    @Query("project") project: unknown,
  ) {
    const [start, end] = calendarRange(from, to);
    if (
      (visibility !== undefined &&
        visibility !== "personal" &&
        visibility !== "workspace" &&
        visibility !== "project") ||
      (project !== undefined &&
        (visibility !== "project" ||
          typeof project !== "string" ||
          !uuid.test(project)))
    )
      throw new BadRequestException();
    const calendar = await inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) => {
        const { rows } = await db.query(
          `SELECT id,title,description,event_version,changed_at,event_day,last_day,starts_at,ends_at
         FROM calendar_entries
         WHERE workspace_id=$1 AND event_day<=$3 AND last_day>=$2
           AND NOT cancelled AND response IS DISTINCT FROM 'declined'
           AND ($4::text IS NULL OR visibility=$4) AND ($5::uuid IS NULL OR project_id=$5)
         ORDER BY event_day,starts_at NULLS FIRST,title,id`,
          [workspace, start, end, visibility ?? null, project ?? null],
        );
        return exportCalendar(rows);
      },
      { recordActivity: false },
    );
    res.set({
      "Content-Type": "text/calendar; charset=utf-8",
      "Content-Disposition": `attachment; filename="forma-calendar-${start}-${end}.ics"`,
    });
    res.send(calendar);
  }

  @Post("import.ics") import(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    body: {
      ics?: unknown;
      open_series?: { from?: unknown; through?: unknown };
    } | null,
  ) {
    const selection = body?.open_series;
    const window =
      selection === undefined
        ? undefined
        : {
            from: civilDay(selection?.from),
            through: civilDay(selection?.through),
          };
    if (
      window &&
      (window.through < window.from ||
        Date.parse(window.through) - Date.parse(window.from) > 365 * 86400000)
    )
      throw new BadRequestException("Invalid open calendar series window");
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        const {
          rows: [{ zone }],
        } = await db.query("SELECT current_setting('TimeZone') AS zone");
        const groups = importCalendar(body?.ics, zone, window);
        let created = 0;
        let existing = 0;
        const checkedZones = new Set<string>();
        for (const group of groups) {
          const parsed = group.instances.map((event) => ({
            title: field(event, "title", 160),
            description: eventDescription(event.description),
            schedule: scheduleInput(event.schedule),
            originalDay: event.originalDay ?? null,
            ...(event.position && { position: event.position }),
          }));
          const batches = parsed[0].position
            ? parsed.map((event) => [event])
            : [parsed];
          for (const events of batches) {
            for (const event of events) {
              if (event.title.includes("\0")) throw new BadRequestException();
              const eventZone = event.schedule.zone;
              if (eventZone && !checkedZones.has(eventZone)) {
                await checkTimeZone(db, eventZone);
                checkedZones.add(eventZone);
              }
            }
            const first = events[0];
            const series = events.length > 1;
            const key = digest(
              first.position
                ? "calendar-import-occurrence:" +
                    JSON.stringify([group.uid, first.position])
                : "calendar-import:" + group.uid,
            )
              .slice(0, 32)
              .replace(
                /^(........)(....)(....)(....)(............)$/,
                "$1-$2-$3-$4-$5",
              );
            const { id, replay } = await reserveCreation(
              db,
              workspace,
              user,
              "calendar_event",
              key,
              series
                ? ["ics import series", group.uid, JSON.stringify(events)]
                : [
                    "ics import",
                    group.uid,
                    first.title,
                    first.description,
                    JSON.stringify(first.schedule),
                  ],
            );
            if (replay) {
              existing += events.length;
              continue;
            }
            for (const [
              index,
              { title, description, schedule, originalDay },
            ] of events.entries()) {
              await db.query(
                `INSERT INTO calendar_events(workspace_id,id,organizer_id,title,description,event_day,event_last_day,starts_at,ends_at,time_zone,personal,
                 series_id,series_ordinal,series_size,series_original_day)
               VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11,$12,$13,$14)`,
                [
                  workspace,
                  index === 0 ? id : randomUUID(),
                  user,
                  title,
                  description,
                  schedule.day,
                  schedule.lastDay,
                  schedule.start,
                  schedule.end,
                  schedule.zone,
                  series ? id : null,
                  series ? index + 1 : null,
                  series ? events.length : null,
                  series ? originalDay : null,
                ],
              );
            }
            created += events.length;
          }
        }
        return { created, existing };
      },
    );
  }

  @Post("conflicts")
  @HttpCode(200)
  conflicts(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body()
    body:
      | (ScheduleInput & {
          recurrence?: unknown;
          exclude_event_id?: unknown;
        })
      | null,
  ) {
    if (
      !body ||
      (body.exclude_event_id !== undefined &&
        (typeof body.exclude_event_id !== "string" ||
          !uuid.test(body.exclude_event_id)))
    )
      throw new BadRequestException();
    const schedule = scheduleInput(body);
    const recurrence = recurrenceRule(body.recurrence);
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await checkTimeZone(db, schedule.zone);
        const schedules = recurrence
          ? expandCalendarSeries(schedule, recurrence).map(
              (instance) => instance.schedule,
            )
          : [schedule];
        const { rows } = await db.query(
          `WITH proposed AS (
           SELECT coalesce(t."start", t.day::timestamptz) AS starts,
                  coalesce(t."end", (coalesce(t."lastDay",t.day)+1)::timestamptz) AS ends
           FROM jsonb_to_recordset($3::jsonb) AS t(day date, "lastDay" date, "start" timestamptz, "end" timestamptz)
         )
         SELECT c.id,c.title,c.event_day,c.last_day,c.starts_at,c.ends_at,c.time_zone
         FROM calendar_entries c JOIN calendar_events e USING (workspace_id,id)
         WHERE c.workspace_id=$1 AND NOT c.cancelled AND c.id IS DISTINCT FROM $4::uuid
           AND c.response IS DISTINCT FROM 'declined'
           AND (e.organizer_id=$2 OR c.response IN ('accepted','tentative'))
           AND EXISTS (
             SELECT 1 FROM proposed p
             WHERE coalesce(e.starts_at,e.event_day::timestamptz)<p.ends
               AND coalesce(e.ends_at,(coalesce(e.event_last_day,e.event_day)+1)::timestamptz)>p.starts
           )
         ORDER BY c.event_day,c.starts_at NULLS FIRST,c.title,c.id
         LIMIT 11`,
          [
            workspace,
            user,
            JSON.stringify(schedules),
            body.exclude_event_id ?? null,
          ],
        );
        return { events: rows.slice(0, 10), more: rows.length > 10 };
      },
      { recordActivity: false },
    );
  }

  @Get("availability-sharing") availabilitySharing(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) =>
        (
          await invitationCommand(() =>
            db.query("SELECT * FROM list_calendar_availability_sharing($1)", [
              workspace,
            ]),
          )
        ).rows,
      { recordActivity: false },
    );
  }

  @Put("projects/:project/availability-sharing") changeAvailabilitySharing(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
    @Body() body: { enabled?: unknown } | null,
  ) {
    if (typeof body?.enabled !== "boolean") throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) =>
        (
          await invitationCommand(() =>
            db.query(
              "SELECT set_calendar_availability_sharing($1,$2,$3) AS enabled",
              [workspace, project, body.enabled],
            ),
          )
        ).rows[0],
      { changeAccess: true },
    );
  }

  @Get("workspace/availability-sharing") workspaceAvailabilitySharing(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) =>
        (
          await db.query(
            "SELECT EXISTS(SELECT FROM calendar_workspace_availability_sharing WHERE workspace_id=$1 AND user_id=$2) AS enabled",
            [workspace, user],
          )
        ).rows[0],
      { recordActivity: false },
    );
  }

  @Put("workspace/availability-sharing") changeWorkspaceAvailabilitySharing(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { enabled?: unknown } | null,
  ) {
    if (typeof body?.enabled !== "boolean") throw new BadRequestException();
    const enabled = body.enabled;
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await db.query(
          enabled
            ? "INSERT INTO calendar_workspace_availability_sharing(workspace_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING"
            : "DELETE FROM calendar_workspace_availability_sharing WHERE workspace_id=$1 AND user_id=$2",
          [workspace, user],
        );
        return { enabled };
      },
      { changeAccess: true },
    );
  }

  @Post("workspace/availability")
  @HttpCode(200)
  workspaceAvailability(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: AvailabilityDraft | null,
  ) {
    return this.checkAvailability(req, workspace, null, body);
  }

  @Post("projects/:project/availability")
  @HttpCode(200)
  projectAvailability(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
    @Body() body: AvailabilityDraft | null,
  ) {
    return this.checkAvailability(req, workspace, project, body);
  }

  private checkAvailability(
    req: Request,
    workspace: string,
    project: string | null,
    body: AvailabilityDraft | null,
  ) {
    if (
      !body ||
      (!project && body.exclude_event_id === undefined) ||
      (body.exclude_event_id !== undefined &&
        (typeof body.exclude_event_id !== "string" ||
          !uuid.test(body.exclude_event_id)))
    )
      throw new BadRequestException();
    const participants = eventParticipants(body.participant_ids, true);
    if (participants && participants.size > 100)
      throw new BadRequestException();
    const schedule = scheduleInput(body);
    const recurrence = recurrenceRule(body.recurrence);
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) => {
        if (project) await requireProjectManager(db, workspace, project);
        await checkTimeZone(db, schedule.zone);
        const schedules = recurrence
          ? expandCalendarSeries(schedule, recurrence).map(
              (instance) => instance.schedule,
            )
          : [schedule];
        const draft = [
          JSON.stringify(schedules),
          participants && [...participants],
        ];
        const eventId = body.exclude_event_id ?? null;
        return (
          await invitationCommand(() =>
            db.query(
              project
                ? "SELECT * FROM check_project_calendar_availability($1,$2,$3,$4,$5)"
                : "SELECT * FROM check_workspace_calendar_availability($1,$2,$3,$4)",
              project
                ? [workspace, project, ...draft, eventId]
                : [workspace, eventId, ...draft],
            ),
          )
        ).rows;
      },
      { recordActivity: false },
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
      recurrence?: unknown;
    },
  ) {
    const title = field(body, "title", 160);
    const visibility =
      body.visibility === undefined ? "project" : body.visibility;
    if (
      title.includes("\0") ||
      (visibility !== "project" &&
        visibility !== "workspace" &&
        visibility !== "personal")
    )
      throw new BadRequestException();
    const project =
      visibility === "project" ? field(body, "project_id", 36) : null;
    if (project ? !uuid.test(project) : body.project_id != null)
      throw new BadRequestException();
    const participants = eventParticipants(
      body.participant_ids,
      Boolean(project),
    );
    const schedule = scheduleInput(body);
    const recurrence = recurrenceRule(body.recurrence);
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
          visibility === "workspace" &&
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
            ? [project ?? visibility, title, schedule.day]
            : [
                project ?? visibility,
                title,
                "timed",
                schedule.start,
                schedule.end,
                schedule.zone,
              ];
        if (description) fingerprint.push(description);
        if (schedule.lastDay) fingerprint.push("last_day", schedule.lastDay);
        const invitees = participants
          ? [...participants.add(user)].sort()
          : null;
        if (invitees)
          fingerprint.push("participants", JSON.stringify(invitees));
        if (recurrence)
          fingerprint.push("recurrence", JSON.stringify(recurrence));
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
          return recurrence
            ? { id, series_id: id, count: recurrence.count }
            : { id };
        }

        const instances = recurrence
          ? expandCalendarSeries(schedule, recurrence)
          : [{ schedule, originalDay: null }];
        for (const [index, instance] of instances.entries()) {
          const eventId = index === 0 ? id : randomUUID();
          const time = instance.schedule;
          await db.query(
            `INSERT INTO calendar_events(workspace_id,project_id,id,organizer_id,title,event_day,description,starts_at,ends_at,time_zone,personal,event_last_day,
                 series_id,series_ordinal,series_size,series_original_day)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
            [
              workspace,
              project,
              eventId,
              user,
              title,
              time.day,
              description,
              time.start,
              time.end,
              time.zone,
              visibility === "personal",
              time.lastDay,
              recurrence ? id : null,
              recurrence ? index + 1 : null,
              recurrence?.count ?? null,
              instance.originalDay,
            ],
          );
          if (project) {
            await invitationCommand(() =>
              db.query(
                "SELECT save_calendar_invitees($1,$2,$3,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
                [workspace, eventId, invitees],
              ),
            );
          } else if (visibility === "workspace") {
            await db.query(
              `INSERT INTO calendar_invitations(workspace_id,project_id,event_id,user_id)
               SELECT m.workspace_id,NULL,$2,m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id AND i.enabled
               WHERE m.workspace_id=$1 AND m.active AND active_workspace_member(m.user_id,m.workspace_id)`,
              [workspace, eventId],
            );
          }
        }
        return recurrence
          ? { id, series_id: id, count: recurrence.count }
          : { id };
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
      return calendarEventPayload(rows[0]);
    });
  }

  @Get("events/:id/participants") eventParticipants(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      await lockEvent(db, workspace, id);
      const {
        rows: [event],
      } = await db.query(
        "SELECT event_version,visibility,can_manage_participants FROM calendar_entries WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!event || event.visibility === "personal")
        throw new NotFoundException();
      if (!event.can_manage_participants) throw new ForbiddenException();
      const { rows } = await invitationCommand(() =>
        db.query<{
          id: string;
          name: string;
          organizer: boolean;
          invited: boolean;
        }>(
          "SELECT id,name,organizer,invited FROM list_calendar_invitees($1,$2)",
          [workspace, id],
        ),
      );
      return { version: event.event_version, participants: rows };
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
      participant_ids?: unknown;
    },
  ) {
    const version = expectedVersion(body?.version);
    const cancel = body.cancelled === true;
    if (
      body.cancelled !== undefined &&
      (!cancel ||
        body.title !== undefined ||
        body.event_day !== undefined ||
        body.last_day !== undefined ||
        body.description !== undefined ||
        body.kind !== undefined ||
        body.starts_at !== undefined ||
        body.ends_at !== undefined ||
        body.time_zone !== undefined ||
        body.participant_ids !== undefined)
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
        `SELECT title,description,event_day,last_day,starts_at,ends_at,time_zone,cancelled,event_version,
          project_id,visibility,can_edit,can_manage_participants FROM calendar_entries WHERE workspace_id=$1 AND id=$2`,
        [workspace, id],
      );
      if (!event) throw new NotFoundException();
      if (!event.can_edit) throw new ForbiddenException();
      if (body.visibility !== undefined && body.visibility !== event.visibility)
        throw new BadRequestException();
      if (schedule && event.starts_at && body.kind === undefined)
        throw new BadRequestException();
      const lastDay =
        body.last_day === undefined &&
        schedule?.day === event.event_day &&
        !event.starts_at &&
        event.last_day !== event.event_day
          ? event.last_day
          : (schedule?.lastDay ?? null);
      await checkTimeZone(db, schedule?.zone ?? null);
      const participants = eventParticipants(
        body.participant_ids,
        event.visibility !== "personal",
      );
      if (schedule && participants) {
        if (!event.can_manage_participants) throw new ForbiddenException();
        const result = await invitationCommand(() =>
          db.query(
            "SELECT save_calendar_invitees($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) AS version",
            [
              workspace,
              id,
              [...participants],
              version,
              title,
              description,
              schedule.day,
              schedule.start,
              schedule.end,
              schedule.zone,
              lastDay,
            ],
          ),
        );
        return result.rows[0];
      }
      if (
        (cancel && event.cancelled) ||
        (!cancel &&
          !event.cancelled &&
          event.title === title &&
          event.description === description &&
          schedule &&
          (schedule.day === null ||
            (event.event_day === schedule.day &&
              event.last_day === (lastDay ?? schedule.day))) &&
          (event.starts_at?.toISOString() ?? null) === schedule.start &&
          (event.ends_at?.toISOString() ?? null) === schedule.end &&
          event.time_zone === schedule.zone)
      )
        return { version: event.event_version };
      if (event.cancelled || event.event_version !== version)
        throw new ConflictException();
      const result = schedule
        ? await db.query(
            `UPDATE calendar_events SET title=$4,description=$5,event_day=$6,starts_at=$7,ends_at=$8,time_zone=$9,event_last_day=$10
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
              lastDay,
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

  @Put("events/:id/series-cancellation") cancelSeries(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version?: unknown } | null,
  ) {
    const version = expectedVersion(body?.version);
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      const {
        rows: [selected],
      } = await db.query(
        "SELECT series_id,series_ordinal,series_size,can_edit FROM calendar_entries WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!selected?.series_id) throw new NotFoundException();
      if (!selected.can_edit) throw new ForbiddenException();
      const scope = [workspace, selected.series_id, selected.series_ordinal];
      const readOccurrences = () =>
        db.query<{
          id: string;
          event_version: number;
          cancelled: boolean;
          can_edit: boolean;
        }>(
          `SELECT id,event_version,cancelled,can_edit FROM calendar_entries
         WHERE workspace_id=$1 AND series_id=$2 AND series_ordinal>=$3 ORDER BY id`,
          scope,
        );
      const expected = selected.series_size - selected.series_ordinal + 1;
      const firstRead = (await readOccurrences()).rows;
      if (
        firstRead.length !== expected ||
        firstRead.some((event) => !event.can_edit)
      )
        throw new ForbiddenException();
      for (const event of firstRead) await lockEvent(db, workspace, event.id);
      const current = (await readOccurrences()).rows;
      if (
        current.length !== expected ||
        current.some((event) => !event.can_edit)
      )
        throw new ForbiddenException();
      const changed = current.filter((event) => !event.cancelled).length;
      if (changed === 0) return { cancelled: 0 };
      if (
        current.find((event) => event.id === id.toLowerCase())
          ?.event_version !== version
      )
        throw new ConflictException();
      const result = await db.query(
        `UPDATE calendar_events SET cancelled=true
         WHERE workspace_id=$1 AND series_id=$2 AND series_ordinal>=$3 AND NOT cancelled`,
        scope,
      );
      if (result.rowCount !== changed) throw new ConflictException();
      return { cancelled: changed };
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
      version = body?.version;
    if (
      !response ||
      !["accepted", "declined", "tentative"].includes(response) ||
      typeof version !== "number" ||
      !Number.isSafeInteger(version) ||
      version < 1
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db, user) => {
        await lockEvent(db, workspace, id);
        const args = [workspace, id, user];
        const { rows } = await db.query(
          "SELECT response,rsvp_version AS version,cancelled FROM calendar_entries WHERE workspace_id=$1 AND id=$2 AND response IS NOT NULL",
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
