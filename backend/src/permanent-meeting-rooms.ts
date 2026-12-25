import {
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { meetingScope } from "./meetings.js";
import { provisionMeetingRoom } from "./meeting-media.js";

@Controller("workspaces/:workspace/meeting-rooms")
export class PermanentMeetingRoomsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT * FROM read_permanent_meeting_rooms($1,NULL)",
        [workspace],
      );
      return { items: rows };
    });
  }

  @Get(":room") read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("room", ParseUUIDPipe) room: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT * FROM read_permanent_meeting_rooms($1,$2)",
        [workspace, room],
      );
      if (!rows[0]) throw new NotFoundException();
      return rows[0];
    });
  }

  @Post("from/:meeting") create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT create_permanent_meeting_room($1,$2) AS id",
        [workspace, meeting],
      );
      return rows[0];
    });
  }

  @Post(":room/open") open(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("room", ParseUUIDPipe) room: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const {
        rows: [{ meeting_id, opened }],
      } = await db.query<{ meeting_id: string; opened: boolean }>(
        "SELECT * FROM open_permanent_meeting_room($1,$2)",
        [workspace, room],
      );
      if (opened) await provisionMeetingRoom(meeting_id);
      return { meeting_id };
    });
  }
}
