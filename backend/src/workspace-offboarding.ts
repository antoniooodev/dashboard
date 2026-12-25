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
import { inWorkspaceGovernance } from "./platform-workspaces.js";

export interface OffboardingCounts {
  projects: number;
  tasks: number;
  events: number;
  folders: number;
}

interface Preview {
  revision: number;
  fingerprint: string;
  eligible: boolean | null;
  counts: OffboardingCounts;
  blockers: string[];
}

interface Completion {
  status: "revoked";
  revision: number;
  counts: OffboardingCounts;
}

function offboardingError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT428") {
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
    }
    if (error.code === "PT409" || error.code === "PT422") {
      throw new ConflictException(
        "Workspace offboarding plan changed or successor unavailable",
      );
    }
    if (error.code === "PT400") throw new BadRequestException();
  }
  throw error;
}

@Controller("workspaces/:workspace/admin/members/:member/offboarding")
export class WorkspaceOffboardingController {
  @Get() preview(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Query("successor") successor?: unknown,
  ) {
    if (
      successor !== undefined &&
      (typeof successor !== "string" || !uuid.test(successor))
    ) {
      throw new BadRequestException();
    }
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<{ plan: Preview }>(
            "SELECT preview_workspace_offboarding($1,$2,$3,$4) AS plan",
            [workspace, member, successor ?? null, digest(token)],
          )
          .catch(offboardingError);
        return rows[0].plan;
      },
      { recordActivity: false },
    );
  }

  @Put() complete(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Body() input: unknown,
  ) {
    if (!input || typeof input !== "object" || Array.isArray(input))
      throw new BadRequestException();
    const {
      successor_id: successor,
      revision,
      fingerprint,
    } = input as Record<string, unknown>;
    const key = req.get("idempotency-key");
    if (
      !key ||
      !uuid.test(key) ||
      Object.keys(input).some(
        (field) => !["successor_id", "revision", "fingerprint"].includes(field),
      ) ||
      (successor !== null &&
        (typeof successor !== "string" || !uuid.test(successor))) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 1 ||
      revision >= 2147483647 ||
      typeof fingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(fingerprint)
    ) {
      throw new BadRequestException();
    }
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<{ outcome: Completion }>(
            "SELECT complete_workspace_offboarding($1,$2,$3,$4,$5,$6,$7) AS outcome",
            [
              workspace,
              member,
              successor,
              revision,
              fingerprint,
              key,
              digest(token),
            ],
          )
          .catch(offboardingError);
        return rows[0].outcome;
      },
      { changeAccess: true },
    );
  }
}

interface OffboardingDelegation {
  expires_at: string | null;
  revision: number;
}

@Controller("platform/offboarding-delegations/:workspace/:operator/:member")
export class PlatformOffboardingDelegationsController {
  @Get() read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("operator", ParseUUIDPipe) operator: string,
    @Param("member", ParseUUIDPipe) member: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query<OffboardingDelegation>(
        "SELECT * FROM read_workspace_offboarding_delegation($1,$2,$3,$4)",
        [token, workspace, operator, member],
      );
      return rows[0];
    });
  }

  @Put() change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("operator", ParseUUIDPipe) operator: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Body() body: unknown,
  ) {
    if (!body || typeof body !== "object" || Array.isArray(body))
      throw new BadRequestException();
    const {
      revision,
      expected_expires_at: previous,
      expires_at: next,
    } = body as Record<string, unknown>;
    const key = req.get("idempotency-key");
    const validExpiry = (value: unknown) =>
      value === null ||
      (typeof value === "string" &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value) &&
        Number.isFinite(Date.parse(value)));
    if (
      !key ||
      !uuid.test(key) ||
      Object.keys(body).some(
        (field) =>
          !["revision", "expected_expires_at", "expires_at"].includes(field),
      ) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision > 2147483647 ||
      !validExpiry(previous) ||
      !validExpiry(next)
    )
      throw new BadRequestException();

    return inWorkspaceGovernance(req, async (db, token) => {
      try {
        const { rows } = await db.query<OffboardingDelegation>(
          "SELECT * FROM change_workspace_offboarding_delegation($1,$2,$3,$4,$5,$6,$7,$8)",
          [token, workspace, operator, member, revision, previous, next, key],
        );
        return rows[0];
      } catch (error) {
        if (
          error instanceof Error &&
          "code" in error &&
          (error.code === "22007" || error.code === "22008")
        )
          throw new BadRequestException("Invalid delegation expiry");
        throw error;
      }
    });
  }
}
