import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { randomBytes, randomUUID } from "node:crypto";
import { uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, origin, session } from "./identity.js";
import { invitationEmail } from "./invitation-email.js";
import {
  invitationMailKey,
  invitationMailSecret,
  newInvitationCode,
} from "./invitation-link.js";

const mailKey = invitationMailKey(process.env.INVITATION_MAIL_TOKEN_KEY);
const invitationStatuses = [
  "all",
  "pending",
  "accepted",
  "cancelled",
  "expired",
];

function readCursor(before: unknown, workspace: string, status: string) {
  if (
    typeof before !== "string" ||
    before.length > 120 ||
    !/^[A-Za-z0-9_-]+$/.test(before)
  )
    throw new BadRequestException("Invalid invitation cursor");
  const decoded = Buffer.from(before, "base64url");
  const [scope, filter, id, extra] = decoded.toString("utf8").split(":");
  if (
    decoded.toString("base64url") !== before ||
    scope !== workspace ||
    filter !== status ||
    !uuid.test(id) ||
    extra !== undefined
  )
    throw new BadRequestException("Invalid invitation cursor");
  return id;
}

function invitationError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400")
      throw new BadRequestException("Invalid invitation filter or cursor");
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
    if (error.code === "PT409")
      throw new ConflictException("Pending workspace invitation exists");
  }
  throw error;
}

@Controller("workspaces/:workspace/admin/invitations")
export class WorkspaceInvitationsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("status") status: unknown = "all",
    @Query("before") before?: unknown,
  ) {
    if (typeof status !== "string" || !invitationStatuses.includes(status))
      throw new BadRequestException("Invalid invitation status");
    const scope = workspace.toLowerCase();
    const cursor =
      before === undefined ? null : readCursor(before, scope, status);
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const {
          rows: [row],
        } = await db
          .query<{
            directory: {
              pending: number;
              invitations: unknown[];
              next: string | null;
            };
          }>("SELECT read_workspace_invitations($1,$2,$3,$4) AS directory", [
            workspace,
            digest(token),
            status === "all" ? null : status,
            cursor,
          ])
          .catch(invitationError);
        const { next, ...directory } = row.directory;
        return {
          ...directory,
          next: next
            ? Buffer.from([scope, status, next].join(":")).toString("base64url")
            : null,
        };
      },
      { recordActivity: false },
    );
  }

  @Post() issue(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { email?: unknown },
  ) {
    const email = invitationEmail(body?.email);
    if (!email)
      throw new BadRequestException("Valid invitation email required");
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const nonce = mailKey ? randomUUID() : null;
        const secret =
          mailKey && nonce
            ? invitationMailSecret(mailKey, workspace, nonce)
            : randomBytes(32).toString("hex");
        const code = newInvitationCode();
        const sessionDigest = digest(token);
        const {
          rows: [invite],
        } = await db
          .query(
            "SELECT id,expires_at FROM issue_workspace_invitation($1,$2,$3,$4,$5)",
            [workspace, sessionDigest, email, digest(secret), digest(code)],
          )
          .catch(invitationError);
        if (nonce)
          await db
            .query("SELECT enqueue_workspace_invitation_mail($1,$2,$3,$4)", [
              workspace,
              sessionDigest,
              invite.id,
              nonce,
            ])
            .catch(invitationError);
        return {
          id: invite.id,
          expiresAt: invite.expires_at,
          url: origin + "/invito#" + secret,
          code,
          ...(nonce ? { delivery: "queued" } : {}),
        };
      },
      { changeAccess: true },
    );
  }

  @Delete(":id")
  @HttpCode(204)
  cancel(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const {
          rows: [row],
        } = await db
          .query("SELECT cancel_workspace_invitation($1,$2,$3) AS cancelled", [
            workspace,
            digest(token),
            id,
          ])
          .catch(invitationError);
        if (!row.cancelled) throw new NotFoundException();
      },
      { changeAccess: true },
    );
  }
}
