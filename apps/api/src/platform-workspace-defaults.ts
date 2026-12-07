import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { isWorkspaceModule, workspaceModules } from "./database.js";
import type { WorkspaceModule } from "./database.js";
import { inWorkspaceGovernance } from "./platform-workspaces.js";

interface StorageDefaults {
  quota_bytes: string;
  retention_days: number;
}

interface WorkspaceDefaults {
  revision: number;
  modules: WorkspaceModule[];
  storage: StorageDefaults | null;
}

function storageValues(input: unknown): StorageDefaults | null {
  if (input === null) return null;
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new BadRequestException("Invalid workspace storage defaults");
  const { quota_bytes: quota, retention_days: retention } = input as Record<
    string,
    unknown
  >;
  if (
    Object.keys(input).some(
      (field) => field !== "quota_bytes" && field !== "retention_days",
    ) ||
    typeof quota !== "string" ||
    !/^[1-9][0-9]{0,18}$/.test(quota) ||
    BigInt(quota) > 9223372036854775807n ||
    typeof retention !== "number" ||
    !Number.isInteger(retention) ||
    retention < 0 ||
    retention > 36500
  )
    throw new BadRequestException("Invalid workspace storage defaults");
  return { quota_bytes: quota, retention_days: retention };
}

@Controller("platform/workspace-defaults")
export class PlatformWorkspaceDefaultsController {
  @Get() read(@Req() req: Request) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<{ defaults: WorkspaceDefaults }>(
        "SELECT read_platform_workspace_defaults($1) AS defaults",
        [token],
      );
      return rows[0].defaults;
    });
  }

  @Put() change(@Req() req: Request, @Body() body: unknown) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new BadRequestException("Invalid workspace defaults");
    const input = body as Record<string, unknown>;
    const { revision, modules } = input;
    const key = req.get("idempotency-key");
    if (
      !key ||
      !uuid.test(key) ||
      Object.keys(input).some(
        (field) =>
          field !== "revision" && field !== "modules" && field !== "storage",
      ) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647 ||
      !Array.isArray(modules) ||
      modules.length > workspaceModules.length ||
      modules.some(
        (module: unknown) =>
          typeof module !== "string" ||
          !isWorkspaceModule(module) ||
          module === "meetings" ||
          module === "chat",
      ) ||
      new Set(modules).size !== modules.length
    )
      throw new BadRequestException("Invalid workspace defaults");
    const storage = storageValues(input.storage);

    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<{ defaults: WorkspaceDefaults }>(
        "SELECT change_platform_workspace_defaults($1,$2,$3,$4,$5,$6) AS defaults",
        [
          token,
          revision,
          modules,
          storage?.quota_bytes ?? null,
          storage?.retention_days ?? null,
          key,
        ],
      );
      return rows[0].defaults;
    });
  }
}
