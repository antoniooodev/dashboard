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
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

interface WorkspaceTimezone {
  timezone: string;
  revision: number;
}

function settingError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400")
      throw new BadRequestException("Invalid timezone");
    if (error.code === "PT409")
      throw new ConflictException("Workspace timezone revision changed");
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
  }
  throw error;
}

function canonicalTimezone(value: unknown) {
  if (typeof value !== "string" || value.length > 80)
    throw new BadRequestException("Invalid timezone");
  const zone = value.trim();
  if (!/^(UTC|[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(zone))
    throw new BadRequestException("Invalid timezone");
  try {
    return new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions()
      .timeZone;
  } catch {
    throw new BadRequestException("Invalid timezone");
  }
}

@Controller("workspaces/:workspace/admin/timezone")
export class WorkspaceTimezoneAdministrationController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<WorkspaceTimezone>(
            "SELECT * FROM read_workspace_timezone($1,$2)",
            [workspace, digest(token)],
          )
          .catch(settingError);
        return rows[0];
      },
      { recordActivity: false },
    );
  }

  @Put() change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { timezone?: unknown; revision?: unknown } | null,
  ) {
    const revision = body?.revision;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647
    )
      throw new BadRequestException("Invalid revision");
    const timezone = canonicalTimezone(body?.timezone);
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<WorkspaceTimezone>(
            "SELECT * FROM change_workspace_timezone($1,$2,$3,$4)",
            [workspace, digest(token), timezone, revision],
          )
          .catch(settingError);
        return rows[0];
      },
      { changeAccess: true },
    );
  }
}
