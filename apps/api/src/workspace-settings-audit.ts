import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace, workspaceModules } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

const pageSize = 50;
const entryKeys = {
  module: new RegExp("^(" + workspaceModules.join("|") + ")$"),
  calendar_publisher: /^[a-f0-9]{64}$/,
  storage_quota: /^-$/,
  timezone: /^-$/,
  team: /^[a-f0-9]{64}$/,
  invitation_security: /^[a-f0-9]{64}$/,
};
type Source = keyof typeof entryKeys;

interface AuditCursor {
  source: Source;
  entry_key: string;
  revision: number;
}

interface AuditRow extends AuditCursor {
  occurred_at: Date;
  actor_name: string | null;
  target_name: string | null;
  change: Record<string, string | boolean | number | null>;
}

function isSource(value: unknown): value is Source {
  return typeof value === "string" && Object.hasOwn(entryKeys, value);
}

function readCursor(before: unknown, workspace: string, filter: string) {
  if (
    typeof before !== "string" ||
    before.length > 200 ||
    !/^[A-Za-z0-9_-]+$/.test(before)
  )
    throw new BadRequestException("Invalid audit cursor");
  const decoded = Buffer.from(before, "base64url");
  const [scope, sourceFilter, source, key, revision, extra] = decoded
    .toString("utf8")
    .split(":");
  if (
    decoded.toString("base64url") !== before ||
    scope !== workspace.toLowerCase() ||
    sourceFilter !== filter ||
    !isSource(source) ||
    !entryKeys[source].test(key) ||
    !/^[1-9][0-9]{0,9}$/.test(revision) ||
    Number(revision) > 2147483647 ||
    extra !== undefined
  )
    throw new BadRequestException("Invalid audit cursor");
  return { source, key, revision: Number(revision) };
}

@Controller("workspaces/:workspace/admin/settings-audit")
export class WorkspaceSettingsAuditController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("source") source: unknown = "all",
    @Query("before") before?: unknown,
  ) {
    if (source !== "all" && !isSource(source))
      throw new BadRequestException("Invalid audit source");
    const cursor =
      before === undefined ? null : readCursor(before, workspace, source);
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<AuditRow>(
            "SELECT * FROM read_workspace_settings_audit($1,$2,$3,$4,$5,$6)",
            [
              workspace,
              digest(token),
              source === "all" ? null : source,
              cursor?.source ?? null,
              cursor?.key ?? null,
              cursor?.revision ?? null,
            ],
          )
          .catch((error: unknown) => {
            if (error instanceof Error && "code" in error) {
              if (error.code === "42501") throw new ForbiddenException();
              if (error.code === "PT400")
                throw new BadRequestException("Invalid audit cursor");
              if (error.code === "PT428")
                throw new HttpException(
                  "Recent multifactor authentication required",
                  428,
                );
            }
            throw error;
          });
        const page = rows.slice(0, pageSize);
        const last = page.at(-1);
        return {
          events: page.map((row) => ({
            source: row.source,
            occurred_at: row.occurred_at,
            actor_name: row.actor_name,
            target_name: row.target_name,
            change: row.change,
          })),
          next:
            rows.length > pageSize && last
              ? Buffer.from(
                  [
                    workspace.toLowerCase(),
                    source,
                    last.source,
                    last.entry_key,
                    last.revision,
                  ].join(":"),
                ).toString("base64url")
              : null,
        };
      },
      { recordActivity: false },
    );
  }
}
