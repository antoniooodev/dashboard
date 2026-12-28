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
  Query,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";
import {
  closeMeetingRoom,
  meetingRoomGrant,
  meetingsConfigured,
  provisionMeetingRoom,
  refreshMeetingSignals,
} from "./meeting-media.js";

function callError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409") throw new ConflictException();
    if (error.code === "PT422") throw new UnprocessableEntityException();
    if (error.code === "PT423") throw new HttpException("Contact paused", 423);
  }
  throw error;
}

function inCalls<T>(
  req: Request,
  workspace: string,
  operation: (db: PoolClient, token: string) => Promise<T>,
) {
  const token = session(req);
  return inWorkspace(token, workspace, "chat", (db) => {
    if (!meetingsConfigured) throw new ForbiddenException();
    return operation(db, digest(token)).catch(callError);
  });
}

/** Calls inside the conversations. They use the rooms of the media service. */
@Controller("workspaces/:workspace/calls")
export class CallsController {
  /** The calls going on, or the past ones of one conversation. */
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("thread") thread?: unknown,
  ) {
    if (
      thread !== undefined &&
      (typeof thread !== "string" || !uuid.test(thread))
    )
      throw new BadRequestException();
    // The interface offers calls only where the media service exists.
    if (!meetingsConfigured) return { enabled: false, items: [] };
    return inCalls(req, w, async (db) => ({
      enabled: true,
      items: (
        await db.query("SELECT read_calls($1,$2) AS item", [w, thread ?? null])
      ).rows.map(({ item }) => item),
    }));
  }

  @Post() async start(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body() body: { id?: unknown; thread_id?: unknown; video?: unknown } | null,
  ) {
    const { id, thread_id: thread, video } = body ?? {};
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      typeof thread !== "string" ||
      !uuid.test(thread) ||
      typeof video !== "boolean"
    )
      throw new BadRequestException();
    const call = await inCalls(req, w, async (db, token) => {
      const {
        rows: [{ call }],
      } = await db.query<{ call: { id: string; media_id: string } }>(
        "SELECT start_call($1,$2,$3,$4,$5) AS call",
        [w, token, thread, id, video],
      );
      return call;
    });
    return this.enter(req, w, call.id, call.media_id);
  }

  @Post(":call/join")
  @HttpCode(200)
  async join(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("call", ParseUUIDPipe) call: string,
  ) {
    const media = await inCalls(req, w, async (db, token) => {
      const { rows } = await db.query<{ media: string }>(
        "SELECT join_call($1,$2,$3) AS media",
        [w, token, call],
      );
      return rows[0].media;
    });
    return this.enter(req, w, call.toLowerCase(), media);
  }

  /** Declines a call that rings, or hangs up. */
  @Post(":call/leave")
  @HttpCode(204)
  async leave(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("call", ParseUUIDPipe) call: string,
  ) {
    const ended = await inCalls(req, w, async (db) => {
      const { rows } = await db.query<{ ended: boolean }>(
        "SELECT leave_call($1,$2) AS ended",
        [w, call],
      );
      return rows[0].ended;
    });
    refreshMeetingSignals();
    if (ended) void closeMeetingRoom(call.toLowerCase());
  }

  private async enter(req: Request, w: string, call: string, media: string) {
    const name = await inWorkspace(
      session(req),
      w,
      "chat",
      async (db, user) =>
        (
          await db.query<{ name: string }>(
            "SELECT name FROM identities WHERE id=$1",
            [user],
          )
        ).rows[0].name,
    );
    try {
      await provisionMeetingRoom(call);
    } catch (error) {
      // Nobody should keep ringing for a room that cannot open.
      await this.leave(req, w, call);
      throw error;
    }
    return { id: call, ...(await meetingRoomGrant(call, media, name)) };
  }
}
