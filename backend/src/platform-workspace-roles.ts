import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { inWorkspaceGovernance } from "./platform-workspaces.js";

interface WorkspaceRole {
  role: "admin" | "user";
  revision: number;
}

@Controller("platform/workspace-roles/:workspace/:account")
export class PlatformWorkspaceRolesController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("account", ParseUUIDPipe) account: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<WorkspaceRole>(
        "SELECT * FROM read_workspace_admin_role($1,$2,$3)",
        [token, workspace, account],
      );
      return rows[0];
    });
  }

  @Put() change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("account", ParseUUIDPipe) account: string,
    @Body() body: { role?: unknown; revision?: unknown } | null,
  ) {
    const key = req.get("idempotency-key");
    const { role, revision } = body ?? {};
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (field) => field !== "role" && field !== "revision",
      ) ||
      !key ||
      !uuid.test(key) ||
      (role !== "admin" && role !== "user") ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647
    )
      throw new BadRequestException("Invalid workspace role change");

    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<WorkspaceRole>(
        "SELECT * FROM change_workspace_admin_role($1,$2,$3,$4,$5,$6)",
        [token, workspace, account, revision, role, key],
      );
      return rows[0];
    });
  }
}
