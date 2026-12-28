import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { field, reserveCreation, uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";
import {
  closeMeetingRoom,
  evictMeetingParticipant,
  meetingsWorkerEnabled,
  meetingRoomGrant,
  meetingsConfigured,
  provisionMeetingRoom,
  refreshMeetingSignals,
} from "./meeting-media.js";

type Meeting = {
  id: string;
  starts_at: string;
  revision: number;
  host: boolean;
  state: string;
  e2ee: boolean;
};

function identifier(value: unknown) {
  if (typeof value !== "string" || !uuid.test(value))
    throw new BadRequestException();
  return value.toLowerCase();
}

function version(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value >= 2147483647
  )
    throw new BadRequestException();
  return value;
}

function instant(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    throw new BadRequestException();
  return value;
}

function schedule(input: unknown) {
  const title = field(input, "title", 160);
  const zone = field(input, "time_zone", 80);
  const body = input as Record<string, unknown>;
  if (
    title.includes("\0") ||
    typeof body.agenda !== "string" ||
    body.agenda.length > 2000 ||
    body.agenda.includes("\0") ||
    !Array.isArray(body.participant_ids) ||
    body.participant_ids.length > 49
  )
    throw new BadRequestException();
  const members = body.participant_ids.map(identifier);
  if (new Set(members).size !== members.length) throw new BadRequestException();
  return {
    title,
    zone,
    e2ee: body.e2ee === true,
    agenda: body.agenda,
    project: body.project_id == null ? null : identifier(body.project_id),
    start: instant(body.starts_at),
    end: instant(body.ends_at),
    members: members.sort(),
  };
}

export function meetingError(error: unknown): never {
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "PT400")
      throw new BadRequestException("Invalid meeting schedule or participant");
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409") throw new ConflictException();
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
    if (error.code === "PT429")
      throw new HttpException("Meeting message rate limit", 429);
    if (error.code === "42501") throw new ForbiddenException();
  }
  throw error;
}

export async function meetingScope<T>(
  req: Request,
  workspace: string,
  operation: (db: PoolClient, user: string) => Promise<T>,
) {
  return inWorkspace(session(req), workspace, "meetings", async (db, user) => {
    if (!meetingsConfigured) throw new ForbiddenException();
    return operation(db, user).catch(meetingError);
  });
}

async function detail(db: PoolClient, workspace: string, meeting: string) {
  const { rows } = await db.query<{ value: Meeting }>(
    "SELECT read_meetings($1,$2,NULL,NULL) AS value",
    [workspace, meeting],
  );
  if (!rows[0]) throw new NotFoundException();
  return rows[0].value;
}

@Controller("workspaces/:workspace/meetings")
export class MeetingsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("after") after?: unknown,
  ) {
    let cursor: [string | null, string | null] = [null, null];
    if (after !== undefined) {
      if (typeof after !== "string" || after.length !== 61 || after[24] !== "_")
        throw new BadRequestException();
      cursor = [instant(after.slice(0, 24)), identifier(after.slice(25))];
    }
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query<{ value: Meeting }>(
        "SELECT read_meetings($1,NULL,$2,$3) AS value",
        [workspace, ...cursor],
      );
      const items = rows.slice(0, 50).map(({ value }) => value);
      const last = items.at(-1);
      return {
        items,
        next:
          rows[50] && last
            ? new Date(last.starts_at).toISOString() + "_" + last.id
            : null,
      };
    });
  }

  @Get("participants") participants(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("project") project?: unknown,
    @Query("q") query: unknown = "",
    @Query("after") after?: unknown,
  ) {
    if (
      typeof query !== "string" ||
      query.length > 160 ||
      /[\0\p{Surrogate}]/u.test(query)
    )
      throw new BadRequestException();
    const projectId = project === undefined ? null : identifier(project);
    const cursor = after === undefined ? null : identifier(after);
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query<{ id: string; name: string }>(
        "SELECT * FROM meeting_roster($1,$2,$3,$4)",
        [workspace, projectId, query.trim(), cursor],
      );
      return { items: rows.slice(0, 50), next: rows[50] ? rows[49].id : null };
    });
  }

  /** People in the room, matched to the media service. Guests use another route. */
  @Get(":meeting/people") people(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT read_meeting_people($1,$2) AS people",
        [workspace, meeting],
      );
      if (!rows[0].people.length) throw new NotFoundException();
      return { items: rows[0].people };
    });
  }

  @Get(":meeting") read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, (db) => detail(db, workspace, meeting));
  }

  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() input: unknown,
  ) {
    const { title, zone, agenda, project, start, end, members, e2ee } =
      schedule(input);
    const key = req.get("idempotency-key");
    if (!key) throw new BadRequestException();
    return meetingScope(req, workspace, async (db, user) => {
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "meeting",
        key,
        [
          title,
          agenda,
          project ?? "",
          start,
          end,
          zone,
          ...members,
          ...(e2ee ? ["e2ee"] : []),
        ],
      );
      if (!replay) {
        await db.query("SELECT save_meeting($1,$2,0,$3,$4,$5,$6,$7,$8,$9)", [
          workspace,
          id,
          title,
          agenda,
          project,
          start,
          end,
          zone,
          members,
        ]);
        if (e2ee)
          await db.query("SELECT enable_meeting_e2ee($1,$2)", [workspace, id]);
      }
      return detail(db, workspace, id);
    });
  }

  @Put(":meeting") update(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Body() input: unknown,
  ) {
    const { title, zone, agenda, project, start, end, members } =
      schedule(input);
    const expected = version((input as { revision?: unknown }).revision);
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT save_meeting($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [
        workspace,
        meeting,
        expected,
        title,
        agenda,
        project,
        start,
        end,
        zone,
        members,
      ]);
      return detail(db, workspace, meeting);
    });
  }

  @Post(":meeting/actions")
  @HttpCode(200)
  async action(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Body()
    body: { action?: string; revision?: unknown; participant_id?: unknown },
  ) {
    const command = body?.action ?? "";
    if (!["start", "end", "cancel", "admit", "remove"].includes(command))
      throw new BadRequestException();
    const expected = version(body.revision);
    const participant =
      command === "admit" || command === "remove"
        ? identifier(body.participant_id)
        : null;
    const updated = await meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query<{
        value: Meeting & { evictions: string[] };
      }>("SELECT change_meeting($1,$2,$3,$4,$5) AS value", [
        workspace,
        meeting,
        expected,
        command,
        participant,
      ]);
      if (command === "start") await provisionMeetingRoom(meeting);
      return rows[0].value;
    });
    const { evictions, ...meetingState } = updated;
    if (command === "remove" || command === "end") {
      refreshMeetingSignals();
      if (!meetingsWorkerEnabled) {
        if (command === "end") void closeMeetingRoom(meeting);
        else
          for (const media of evictions)
            void evictMeetingParticipant(meeting, media);
      }
    }
    return meetingState;
  }

  @Post(":meeting/leave")
  @HttpCode(204)
  async leave(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    const media = await meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query<{ id: string | null }>(
        "SELECT leave_meeting_room($1,$2,$3) AS id",
        [workspace, meeting, digest(session(req))],
      );
      return rows[0].id;
    });
    if (media && !meetingsWorkerEnabled)
      void evictMeetingParticipant(meeting, media);
  }

  @Post(":meeting/access")
  @HttpCode(200)
  access(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, async (db, user) => {
      const { rows } = await db.query<{
        value: { status: "waiting" | "admitted"; media_id?: string };
        name: string;
      }>(
        "SELECT request_meeting_access($1,$2,$3) AS value, name FROM identities WHERE id=$4",
        [workspace, meeting, digest(session(req)), user],
      );
      const { value, name } = rows[0];
      if (!value.media_id) return value;
      const room = await detail(db, workspace, meeting);
      return {
        ...(await meetingRoomGrant(meeting, value.media_id, name)),
        e2ee: room.e2ee,
      };
    });
  }
}
