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
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

interface ModuleSetting {
  module: "calendar" | "notes";
  enabled: boolean;
  revision: number;
  can_enable: boolean;
}

function moduleError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400") throw new BadRequestException();
    if (error.code === "PT409")
      throw new ConflictException("Workspace module revision changed");
    if (error.code === "PT422")
      throw new UnprocessableEntityException(
        "Workspace module dependency unavailable",
      );
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
  }
  throw error;
}

@Controller("workspaces/:workspace/admin/modules")
export class WorkspaceModuleAdministrationController {
  @Get() list(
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
          .query<ModuleSetting>(
            "SELECT * FROM read_workspace_module_settings($1,$2)",
            [workspace, digest(token)],
          )
          .catch(moduleError);
        return { modules: rows };
      },
      { recordActivity: false },
    );
  }

  @Put(":module") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("module") module: string,
    @Body() body: { enabled?: unknown; revision?: unknown } | null,
  ) {
    if (
      (module !== "calendar" && module !== "notes") ||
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
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const {
          rows: [setting],
        } = await db
          .query<ModuleSetting>(
            "SELECT * FROM change_workspace_module($1,$2,$3,$4,$5)",
            [workspace, digest(token), module, enabled, revision],
          )
          .catch(moduleError);
        return setting;
      },
      { changeAccess: true },
    );
  }
}
