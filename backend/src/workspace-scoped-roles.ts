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
import {
  governanceNames,
  inWorkspaceGovernance,
} from "./platform-workspaces.js";
import { isWorkspaceModule } from "./database.js";

export function expectedRevision(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value >= 2147483647
  )
    throw new BadRequestException("Invalid revision");
  return value;
}

export function roleExpiry(value: unknown): string | null {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    throw new BadRequestException("Invalid expiry");
  return value;
}

interface ScopedRoles {
  owner: boolean;
  super_admins: { account_id: string }[];
  grants: { account_id: string }[];
}

@Controller("platform/workspaces/:workspace/scoped-roles")
export class WorkspaceScopedRolesController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<{ result: ScopedRoles }>(
        "SELECT read_scoped_workspace_roles($1,$2) AS result",
        [workspace, token],
      );
      const { result } = rows[0];
      if (!result.owner) return result;
      // A grant can belong to an account outside the listed members.
      const names = await governanceNames(
        db,
        token,
        [...result.super_admins, ...result.grants].map(
          ({ account_id }) => account_id,
        ),
      );
      const named = (grant: { account_id: string }) => ({
        ...grant,
        account_name: names.account(grant.account_id),
      });
      return {
        ...result,
        super_admins: result.super_admins.map(named),
        grants: result.grants.map(named),
      };
    });
  }

  @Put("super-admins/:account") superAdmin(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("account", ParseUUIDPipe) account: string,
    @Body() body: { revision?: unknown; expires_at?: unknown } | null,
  ) {
    const revision = expectedRevision(body?.revision);
    const expiry = roleExpiry(body?.expires_at);
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_workspace_super_admin($1,$2,$3,$4,$5) AS revision",
        [workspace, token, account, revision, expiry],
      );
      return rows[0];
    });
  }

  @Put("custom/:role") customRole(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("role", ParseUUIDPipe) role: string,
    @Body()
    input: {
      revision?: unknown;
      name?: unknown;
      active?: unknown;
      capabilities?: unknown;
    } | null,
  ) {
    const revision = expectedRevision(input?.revision);
    const name = typeof input?.name === "string" ? input.name.trim() : "";
    const capabilities = input?.capabilities;
    if (
      !name ||
      name.length > 80 ||
      /[\p{Cc}\p{Surrogate}]/u.test(name) ||
      typeof input?.active !== "boolean" ||
      !Array.isArray(capabilities) ||
      capabilities.length < 1 ||
      capabilities.length > 9 ||
      new Set(capabilities).size !== capabilities.length ||
      capabilities.some(
        (value) =>
          typeof value !== "string" ||
          (value !== "membership.audit" &&
            (!value.startsWith("modules.") ||
              !isWorkspaceModule(value.slice(8)))),
      )
    )
      throw new BadRequestException("Invalid custom role");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_workspace_custom_role($1,$2,$3,$4,$5,$6,$7) AS revision",
        [workspace, token, role, revision, name, capabilities, input.active],
      );
      return rows[0];
    });
  }

  @Put("custom/:role/accounts/:account") assignCustomRole(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("role", ParseUUIDPipe) role: string,
    @Param("account", ParseUUIDPipe) account: string,
    @Body() body: { revision?: unknown; expires_at?: unknown } | null,
  ) {
    const revision = expectedRevision(body?.revision);
    const expiry = roleExpiry(body?.expires_at);
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT save_workspace_custom_role_grant($1,$2,$3,$4,$5,$6) AS revision",
        [workspace, token, role, account, revision, expiry],
      );
      return rows[0];
    });
  }
}
