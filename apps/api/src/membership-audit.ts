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
import { uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

const pageSize = 50;

interface MembershipAuditEvent {
  member_id: string;
  member_name: string | null;
  actor_id: string;
  actor_name: string | null;
  status: "active" | "suspended" | "revoked";
  revision: number;
  occurred_at: string;
}

@Controller("workspaces/:workspace/admin/audit")
export class MembershipAuditController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("status") status: unknown = "all",
    @Query("before") before?: unknown,
  ) {
    if (
      status !== "all" &&
      status !== "active" &&
      status !== "suspended" &&
      status !== "revoked"
    )
      throw new BadRequestException();
    let cursorMember: string | null = null;
    let cursorRevision: number | null = null;
    if (before !== undefined) {
      if (typeof before !== "string" || before.length > 47)
        throw new BadRequestException();
      const [member, revision, extra] = before.split(":");
      if (
        !uuid.test(member) ||
        revision === undefined ||
        !/^[1-9][0-9]{0,9}$/.test(revision) ||
        Number(revision) > 2147483647 ||
        extra !== undefined
      )
        throw new BadRequestException();
      cursorMember = member;
      cursorRevision = Number(revision);
    }

    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query<MembershipAuditEvent>(
            "SELECT * FROM read_workspace_membership_audit_log($1,$2,$3,$4,$5)",
            [
              workspace,
              digest(token),
              status === "all" ? null : status,
              cursorMember,
              cursorRevision,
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
        const events = rows.slice(0, pageSize);
        const last = events.at(-1);
        return {
          events,
          next:
            rows.length > pageSize && last
              ? `${last.member_id}:${last.revision}`
              : null,
        };
      },
      { recordActivity: false },
    );
  }
}
