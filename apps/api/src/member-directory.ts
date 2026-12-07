import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Query,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";
import { assistedResetEnabled } from "./platform-credential-resets.js";

const pageSize = 50;

export const directoryCountColumns = `count(*)::int AS registered,
  count(*) FILTER(WHERE status='active')::int AS active,
  count(*) FILTER(WHERE status='suspended')::int AS suspended,
  count(*) FILTER(WHERE status='revoked')::int AS revoked`;

interface Member {
  id: string;
  name: string;
  status: "active" | "suspended" | "revoked";
  role: "user" | "admin";
  revision: number;
  canChangeStatus: boolean;
  canOffboard?: true;
  canResetCredentials?: true;
}

@Controller("workspaces/:workspace/admin/members")
export class MemberDirectoryController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("q") query: unknown = "",
    @Query("status") status: unknown = "all",
    @Query("after") after?: unknown,
    @Query("team") team?: unknown,
    @Query("role") role: unknown = "all",
  ) {
    if (
      typeof query !== "string" ||
      query.length > 160 ||
      query.includes("\0") ||
      (status !== "all" &&
        status !== "active" &&
        status !== "suspended" &&
        status !== "revoked") ||
      (role !== "all" && role !== "user" && role !== "admin") ||
      (after !== undefined &&
        (typeof after !== "string" || !uuid.test(after))) ||
      (team !== undefined && (typeof team !== "string" || !uuid.test(team)))
    )
      throw new BadRequestException();

    return inWorkspace(session(req), workspace, "overview", async (db) => {
      const { rows } = await db.query<{
        registered: number;
        active: number;
        suspended: number;
        revoked: number;
        members: Member[];
        teams: { id: string; name: string }[];
        teamAvailable: boolean;
      }>(
        `WITH scoped AS MATERIALIZED (
           SELECT id,name,status,role,status_revision FROM workspace_member_directory WHERE workspace_id=$1
         ), teams AS MATERIALIZED (
           SELECT id,name FROM workspace_member_directory_teams WHERE workspace_id=$1
         ), candidates AS (
           SELECT id,name,status,role,status_revision AS revision
           FROM scoped
           WHERE strpos(lower(name),lower($2))>0
             AND ($3::text IS NULL OR status=$3)
             AND ($4::uuid IS NULL OR id>$4)
             AND ($8::text IS NULL OR role=$8)
             AND ($7::uuid IS NULL OR id IN (
               SELECT user_id FROM workspace_member_directory_team_members
               WHERE workspace_id=$1 AND team_id=$7
             ))
           ORDER BY id LIMIT $5
         )
         SELECT ${directoryCountColumns},
           coalesce((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.name,t.id) FROM teams t),'[]') AS teams,
           ($7::uuid IS NULL OR EXISTS(SELECT FROM teams WHERE id=$7)) AS "teamAvailable",
           coalesce((SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
             'canChangeStatus',$6::boolean AND c.status<>'revoked' AND can_change_membership_status($1,c.id)) ||
             CASE WHEN $6::boolean AND c.status<>'revoked' AND can_prepare_workspace_offboarding($1,c.id)
               THEN '{"canOffboard":true}'::jsonb ELSE '{}'::jsonb END ||
             CASE WHEN $9::boolean AND c.status='active' AND can_request_workspace_credential_reset($1,c.id)
               THEN '{"canResetCredentials":true}'::jsonb ELSE '{}'::jsonb END ORDER BY c.id)
             FROM candidates c),'[]') AS members
         FROM scoped
         HAVING can_read_workspace_members($1)`,
        [
          workspace,
          query.trim(),
          status === "all" ? null : status,
          after ?? null,
          pageSize + 1,
          membershipAdminEnabled,
          team ?? null,
          role === "all" ? null : role,
          membershipAdminEnabled && assistedResetEnabled,
        ],
      );
      const page = rows[0];
      if (!page) throw new ForbiddenException();
      if (!page.teamAvailable) throw new NotFoundException();
      return {
        counts: {
          registered: page.registered,
          active: page.active,
          suspended: page.suspended,
          revoked: page.revoked,
        },
        teams: page.teams,
        members: page.members.slice(0, pageSize),
        next:
          page.members.length > pageSize ? page.members[pageSize - 1].id : null,
      };
    });
  }

  @Put(":member/status") changeStatus(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("member", ParseUUIDPipe) member: string,
    @Body() body: { status?: unknown; revision?: unknown },
  ) {
    if (
      (body?.status !== "active" &&
        body?.status !== "suspended" &&
        body?.status !== "revoked") ||
      typeof body.revision !== "number" ||
      !Number.isInteger(body.revision) ||
      body.revision < 1 ||
      body.revision > 2147483647
    )
      throw new BadRequestException();

    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const {
          rows: [result],
        } = await db
          .query(
            "SELECT outcome,revision FROM transition_workspace_membership($1,$2,$3,$4,$5)",
            [workspace, member, body.status, body.revision, digest(token)],
          )
          .catch((error: unknown) => {
            if (
              error instanceof Error &&
              "code" in error &&
              error.code === "PT422"
            )
              throw new UnprocessableEntityException(
                "Company resources must be handed over before revocation",
              );
            throw error;
          });
        if (result.outcome === "conflict") throw new ConflictException();
        if (result.outcome === "mfa_required")
          throw new HttpException(
            "Recent multifactor authentication required",
            428,
          );
        if (result.outcome !== "saved") throw new ForbiddenException();
        return { status: body.status, revision: result.revision };
      },
      { changeAccess: true },
    );
  }
}
