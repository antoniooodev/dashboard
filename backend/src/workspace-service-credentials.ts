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
  UnauthorizedException,
} from "@nestjs/common";
import { randomBytes } from "node:crypto";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { digest, transaction } from "./database.js";
import { inWorkspaceGovernance } from "./platform-workspaces.js";

@Controller("platform/workspaces/:workspace/service-credentials")
export class WorkspaceServiceCredentialsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspaceGovernance(req, async (db, sessionDigest) => {
      const { rows } = await db.query(
        "SELECT read_workspace_service_credentials($1,$2) AS items",
        [workspace, sessionDigest],
      );
      return rows[0];
    });
  }

  @Put(":id") issue(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    input: { label?: unknown; minutes?: unknown; replaces?: unknown } | null,
  ) {
    const label = input?.label;
    const minutes = input?.minutes;
    const replaces = input?.replaces;
    if (
      typeof label !== "string" ||
      !label.trim() ||
      label.trim().length > 100 ||
      /[\p{Cc}\p{Surrogate}]/u.test(label) ||
      typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < 5 ||
      minutes > 1440 ||
      (replaces != null &&
        (typeof replaces !== "string" || !uuid.test(replaces)))
    )
      throw new BadRequestException("Invalid service credential");

    return inWorkspaceGovernance(req, async (db, sessionDigest) => {
      const secret = randomBytes(32).toString("hex");
      const { rows } = await db.query(
        "SELECT issue_workspace_service_credential($1,$2,$3,$4,$5,$6,$7) AS result",
        [
          workspace,
          sessionDigest,
          id,
          label.trim(),
          digest(secret),
          minutes,
          replaces ?? null,
        ],
      );
      const { issued, ...result } = rows[0].result;
      return { ...result, ...(issued && { token: secret }) };
    });
  }

  @Delete(":id")
  @HttpCode(204)
  async revoke(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    await inWorkspaceGovernance(req, async (db, sessionDigest) => {
      await db.query("SELECT revoke_workspace_service_credential($1,$2,$3)", [
        workspace,
        sessionDigest,
        id,
      ]);
    });
  }
}

@Controller("service/workspaces/:workspace/status")
export class ServiceWorkspaceStatusController {
  @Get() status(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const authorization = /^Bearer ([0-9a-f]{64})$/i.exec(
      req.get("authorization") ?? "",
    );
    if (!authorization) throw new UnauthorizedException();
    return transaction(async (db) => {
      const { rows } = await db.query(
        "SELECT read_service_workspace_status($1,$2) AS status",
        [workspace, digest(authorization[1])],
      );
      if (!rows[0].status) throw new UnauthorizedException();
      return rows[0].status;
    });
  }
}
