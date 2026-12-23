import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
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
import { randomBytes, randomUUID } from "node:crypto";
import type { Request, Response } from "express";
import { digest, pool } from "./database.js";
import { session } from "./identity.js";
import {
  evictMeetingParticipant,
  meetingRoomGrant,
  meetingsConfigured,
  meetingsWorkerEnabled,
  refreshMeetingSignals,
} from "./meeting-media.js";
import {
  meetingGuestCookie,
  meetingGuestCookieOptions,
  meetingGuestSession,
} from "./meeting-guest-cookie.js";
import { meetingScope } from "./meetings.js";

@Controller("workspaces/:workspace/meetings/:meeting/guests")
export class MeetingGuestAdministrationController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
  ) {
    return meetingScope(req, workspace, async (db) => {
      const { rows } = await db.query(
        "SELECT read_meeting_guests($1,$2) AS result",
        [workspace, meeting],
      );
      return rows[0].result;
    });
  }

  @Post() invite(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Body() input: { label?: unknown; minutes?: unknown } | null,
  ) {
    const label = typeof input?.label === "string" ? input.label.trim() : "";
    const minutes = input?.minutes;
    if (
      !label ||
      label.length > 80 ||
      /[\0\p{Surrogate}]/u.test(label) ||
      typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < 5 ||
      minutes > 10080
    )
      throw new BadRequestException();
    return meetingScope(req, workspace, async (db) => {
      const token = randomBytes(32).toString("hex");
      const id = randomUUID();
      const { rows } = await db.query(
        "SELECT create_meeting_guest_invitation($1,$2,$3,$4,$5,$6,$7) AS expires_at",
        [
          workspace,
          meeting,
          digest(session(req)),
          id,
          label,
          digest(token),
          minutes,
        ],
      );
      return {
        id,
        expires_at: rows[0].expires_at,
        path: "/riunione-invitato#" + token,
      };
    });
  }

  @Put(":guest")
  @HttpCode(204)
  async moderate(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("meeting", ParseUUIDPipe) meeting: string,
    @Param("guest", ParseUUIDPipe) guest: string,
    @Body() input: { action?: string } | null,
  ) {
    const action = input?.action;
    if (action !== "admit" && action !== "revoke")
      throw new BadRequestException();
    await meetingScope(req, workspace, async (db) => {
      await db.query("SELECT change_meeting_guest($1,$2,$3,$4)", [
        workspace,
        meeting,
        guest,
        action,
      ]);
    });
    if (action === "revoke") {
      refreshMeetingSignals();
      if (!meetingsWorkerEnabled) void evictMeetingParticipant(meeting, guest);
    }
  }
}

@Controller("meeting-guest")
export class MeetingGuestSessionController {
  @Post("redeem")
  @HttpCode(204)
  async redeem(
    @Body() input: { token?: unknown } | null,
    @Res({ passthrough: true }) res: Response,
  ) {
    if (!meetingsConfigured) throw new NotFoundException();
    if (typeof input?.token !== "string" || !/^[a-f\d]{64}$/.test(input.token))
      throw new BadRequestException();
    const token = randomBytes(32).toString("hex");
    const { rows } = await pool.query<{ redeemed: boolean }>(
      "SELECT redeem_meeting_guest($1,$2) AS redeemed",
      [digest(input.token), digest(token)],
    );
    if (!rows[0].redeemed) throw new NotFoundException();
    res.cookie(meetingGuestCookie, token, {
      ...meetingGuestCookieOptions,
      maxAge: 7 * 86400000,
    });
  }

  @Get() async access(@Req() req: Request) {
    if (!meetingsConfigured) throw new NotFoundException();
    const token = meetingGuestSession(req);
    if (!token) throw new ForbiddenException();
    const {
      rows: [guest],
    } = await pool.query<{
      id: string;
      meeting_id: string;
      label: string;
      access: "waiting" | "admitted";
    }>("SELECT * FROM read_meeting_guest($1)", [digest(token)]);
    if (!guest) throw new NotFoundException();
    return guest.access === "admitted"
      ? meetingRoomGrant(guest.meeting_id, guest.id, guest.label)
      : { status: "waiting" };
  }
}
