import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

const pageSize = 50;

interface PublisherState {
  enabled: boolean;
  revision: number;
}

interface PublisherMember extends PublisherState {
  id: string;
  name: string;
  eligible: boolean;
}

function publisherError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400") throw new BadRequestException();
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
    if (error.code === "PT409")
      throw new ConflictException("Calendar publisher revision changed");
  }
  throw error;
}

@Controller("workspaces/:workspace/admin/calendar-publishers")
export class CalendarPublisherAdministrationController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("after") after?: unknown,
  ) {
    if (after !== undefined && (typeof after !== "string" || !uuid.test(after)))
      throw new BadRequestException();
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "calendar",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<PublisherMember>(
            "SELECT * FROM list_calendar_publishers($1,$2,$3)",
            [workspace, digest(token), after ?? null],
          )
          .catch(publisherError);
        return {
          members: rows.slice(0, pageSize),
          next: rows.length > pageSize ? rows[pageSize - 1].id : null,
        };
      },
      { recordActivity: false },
    );
  }

  @Put(":member") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Body() body: { enabled?: unknown; revision?: unknown } | null,
  ) {
    if (
      typeof body?.enabled !== "boolean" ||
      typeof body.revision !== "number" ||
      !Number.isInteger(body.revision) ||
      body.revision < 0 ||
      body.revision > 2147483647
    )
      throw new BadRequestException();
    const { enabled, revision } = body;
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "calendar",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<PublisherState>(
            "SELECT * FROM change_calendar_publisher($1,$2,$3,$4,$5)",
            [workspace, digest(token), member, enabled, revision],
          )
          .catch(publisherError);
        return rows[0];
      },
      { changeAccess: true },
    );
  }
}
