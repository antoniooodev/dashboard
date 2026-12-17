import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { digest } from "./database.js";
import { session } from "./identity.js";
import { meetingScope } from "./meetings.js";

function text(value: unknown, maximum: number, allowEmpty = false) {
  if (
    typeof value !== "string" ||
    value.length > maximum ||
    /[\0\p{Surrogate}]/u.test(value)
  )
    throw new BadRequestException();
  const result = value.trim();
  if (!allowEmpty && !result) throw new BadRequestException();
  return result;
}

@Controller("workspaces/:workspace/meetings/:meeting")
export class MeetingCollaborationController {
  @Get("messages") messages(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT read_meeting_messages($1,$2,$3) AS result",
        [workspace, meeting, digest(session(req))],
      );
      return rows[0].result;
    });
  }

  @Put("messages/:id")
  @HttpCode(204)
  sendMessage(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() input: { body?: unknown } | null,
  ) {
    const body = text(input?.body, 2000);
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT send_meeting_message($1,$2,$3,$4,$5)", [
        workspace,
        meeting,
        digest(session(req)),
        id,
        body,
      ]);
    });
  }

  @Put("messages/:id/reactions/:kind")
  @HttpCode(204)
  react(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("kind") kind: string,
    @Body() body: { active?: unknown } | null,
  ) {
    if (
      !["like", "clap", "heart"].includes(kind) ||
      typeof body?.active !== "boolean"
    )
      throw new BadRequestException();
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT react_to_meeting_message($1,$2,$3,$4,$5,$6)", [
        workspace,
        meeting,
        digest(session(req)),
        id,
        kind,
        body.active,
      ]);
    });
  }

  @Delete("messages/:id")
  @HttpCode(204)
  hideMessage(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT hide_meeting_message($1,$2,$3,$4)", [
        workspace,
        meeting,
        digest(session(req)),
        id,
      ]);
    });
  }

  @Get("minutes") minutes(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT read_meeting_minutes($1,$2) AS result",
        [workspace, meeting],
      );
      return rows[0].result;
    });
  }

  @Put("minutes")
  @HttpCode(204)
  saveMinutes(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Body()
    input: {
      revision?: unknown;
      summary?: unknown;
      decisions?: unknown;
      note_id?: unknown;
    } | null,
  ) {
    const revision = input?.revision;
    const note = input?.note_id ?? null;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      (note !== null && (typeof note !== "string" || !uuid.test(note)))
    )
      throw new BadRequestException();
    const summary = text(input?.summary, 12000, true);
    const decisions = text(input?.decisions, 8000, true);
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT save_meeting_minutes($1,$2,$3,$4,$5,$6)", [
        workspace,
        meeting,
        revision,
        summary,
        decisions,
        note,
      ]);
    });
  }

  @Put("minutes/actions/:item")
  @HttpCode(204)
  addAction(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Param("item", ParseUUIDPipe) item: string,
    @Body() body: { title?: unknown } | null,
  ) {
    const title = text(body?.title, 160);
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT add_meeting_action_item($1,$2,$3,$4)", [
        workspace,
        meeting,
        item,
        title,
      ]);
    });
  }
}
