import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  Res,
} from "@nestjs/common";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import type { Request, Response } from "express";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  meetingRecordingKey,
  meetingRecordingStorage,
} from "./meeting-recording-storage.js";
import { meetingScope } from "./meetings.js";

const storage = meetingRecordingStorage();

@Controller("workspaces/:workspace/meetings/:meeting/recording")
export class MeetingRecordingsController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    if (!storage) throw new NotFoundException();
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT read_meeting_capture($1,$2) AS result",
        [workspace, meeting],
      );
      return {
        ...rows[0].result,
        transcription_allowed:
          rows[0].result.transcription_allowed &&
          Boolean(process.env.MEETINGS_TRANSCRIPTION_URL),
      };
    });
  }

  @Put("consent")
  @HttpCode(204)
  consent(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    if (!storage) throw new NotFoundException();
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT consent_to_meeting_capture($1,$2)", [
        workspace,
        meeting,
      ]);
    });
  }

  @Post("actions")
  @HttpCode(204)
  change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Body() input: { action?: string; transcription?: unknown } | null,
  ) {
    if (!storage) throw new NotFoundException();
    const action = input?.action;
    const wantsTranscript = input?.transcription ?? false;
    if (
      (action !== "start" && action !== "stop") ||
      typeof wantsTranscript !== "boolean" ||
      (wantsTranscript && !process.env.MEETINGS_TRANSCRIPTION_URL)
    )
      throw new BadRequestException();
    return meetingScope(req, workspace, async (db) => {
      await db.query("SELECT change_meeting_capture($1,$2,$3,$4)", [
        workspace,
        meeting,
        action,
        wantsTranscript,
      ]);
    });
  }

  @Get("download") async download(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    if (!storage) throw new NotFoundException();
    const file = await meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query<{ id: string | null }>(
        "SELECT meeting_recording_download($1,$2) AS id",
        [workspace, meeting],
      );
      const id = rows[0].id;
      if (!id) throw new NotFoundException();
      const object = await storage.client
        .send(
          new GetObjectCommand({
            Bucket: storage.bucket,
            Key: meetingRecordingKey(workspace, meeting, id),
          }),
          { abortSignal: AbortSignal.timeout(10000) },
        )
        .catch(() => {
          throw new NotFoundException();
        });
      if (!object.Body) throw new NotFoundException();
      return object.Body as Readable;
    });
    res
      .attachment("registrazione-riunione.mp4")
      .set("Content-Type", "video/mp4");
    await pipeline(file, res).catch(() => res.destroy());
  }
}
