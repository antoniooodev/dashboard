import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import {
  governanceNames,
  inWorkspaceGovernance,
} from "./platform-workspaces.js";

const grantKinds = new Map([
  ["workspace_provisioner", "platform"],
  ["holding_provisioner", "platform"],
  ["workspace_operator", "workspace"],
  ["holding_operator", "holding"],
  ["workspace_audit_reader", "workspace"],
  ["holding_audit_reader", "holding"],
  ["workspace_recovery_reader", "workspace"],
]);
const utcTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/u;
const pageSize = 50;

interface Grant {
  account_id: string;
  expires_at: string | null;
  revision: number;
}

function grantScope(kind: string, value: unknown) {
  const scope = grantKinds.get(kind);
  if (
    !scope ||
    (scope === "platform"
      ? value !== undefined && value !== null
      : typeof value !== "string" || !uuid.test(value))
  )
    throw new BadRequestException("Invalid platform delegation scope or kind");
  return typeof value === "string" ? value.toLowerCase() : null;
}

function expiry(value: unknown) {
  if (value === null) return null;
  if (
    typeof value !== "string" ||
    !utcTimestamp.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    throw new BadRequestException("Invalid platform delegation expiry");
  return value;
}

@Controller("platform/delegations")
export class PlatformDelegationsController {
  @Get(":kind") list(
    @Req() req: Request,
    @Param("kind") kind: string,
    @Query("scope_id") scopeInput?: unknown,
    @Query("after", new ParseUUIDPipe({ optional: true })) after?: string,
  ) {
    const scope = grantScope(kind, scopeInput);
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<Grant>(
        "SELECT * FROM list_platform_delegations($1,$2,$3,$4)",
        [token, kind, scope, after ?? null],
      );
      const items = rows.slice(0, pageSize);
      const names = await governanceNames(
        db,
        token,
        items.map(({ account_id }) => account_id),
      );
      return {
        items: items.map((grant) => ({
          ...grant,
          account_name: names.account(grant.account_id),
        })),
        next:
          rows.length > pageSize ? (items.at(-1)?.account_id ?? null) : null,
      };
    });
  }

  @Put(":kind/:account") change(
    @Req() req: Request,
    @Param("kind") kind: string,
    @Param("account", ParseUUIDPipe) account: string,
    @Body() body: unknown,
  ) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new BadRequestException("Invalid platform delegation change");
    const input = body as Record<string, unknown>;
    const revision = input.revision;
    const key = req.get("idempotency-key");
    if (
      !key ||
      !uuid.test(key) ||
      Object.keys(input).some(
        (field) =>
          ![
            "scope_id",
            "revision",
            "expected_expires_at",
            "expires_at",
          ].includes(field),
      ) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647
    )
      throw new BadRequestException(
        "Invalid platform delegation revision or key",
      );
    const scope = grantScope(kind, input.scope_id);
    const expectedExpiry = expiry(input.expected_expires_at);
    const nextExpiry = expiry(input.expires_at);
    return inWorkspaceGovernance(req, async (db, token) => {
      try {
        const { rows } = await db.query<Grant>(
          "SELECT * FROM change_platform_delegation($1,$2,$3,$4,$5,$6,$7,$8)",
          [
            token,
            kind,
            scope,
            account,
            revision,
            expectedExpiry,
            nextExpiry,
            key,
          ],
        );
        return rows[0];
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "22007" || error.code === "22008")
        )
          throw new BadRequestException("Invalid platform delegation expiry");
        throw error;
      }
    });
  }
}
