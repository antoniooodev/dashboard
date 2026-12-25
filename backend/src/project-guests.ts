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
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { currentUser, digest, inWorkspace, transaction } from "./database.js";
import { session } from "./identity.js";
import { expectedRevision, roleExpiry } from "./workspace-scoped-roles.js";

const guestSections = ["tasks", "calendar", "notes"];

async function guestCommand<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof Error && "code" in error) {
      if (error.code === "42501") throw new ForbiddenException();
      if (error.code === "PT400") throw new BadRequestException();
      if (error.code === "PT404") throw new NotFoundException();
      if (error.code === "PT409") throw new ConflictException();
      if (error.code === "PT428")
        throw new HttpException(
          "Recent multifactor authentication required",
          428,
        );
    }
    throw error;
  }
}

@Controller()
export class ProjectGuestsController {
  @Get("workspaces/:workspace/projects/:project/guests") list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
  ) {
    return guestCommand(() =>
      inWorkspace(session(req), workspace, "projects", async (db) => {
        const { rows } = await db.query(
          "SELECT list_project_guest_grants($1,$2) AS items",
          [workspace, project],
        );
        return rows[0];
      }),
    );
  }

  @Put("workspaces/:workspace/projects/:project/guests/:account") save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
    @Param("account", ParseUUIDPipe) account: string,
    @Body()
    input: {
      revision?: unknown;
      expires_at?: unknown;
      sections?: unknown;
    } | null,
  ) {
    const revision = expectedRevision(input?.revision);
    const expiry = roleExpiry(input?.expires_at);
    const sections = input?.sections;
    if (
      !Array.isArray(sections) ||
      sections.length < 1 ||
      sections.length > guestSections.length ||
      new Set(sections).size !== sections.length ||
      sections.some((section) => !guestSections.includes(section))
    )
      throw new BadRequestException("Invalid guest sections");
    const token = session(req);
    return guestCommand(() =>
      inWorkspace(
        token,
        workspace,
        "projects",
        async (db) => {
          if (expiry !== null) {
            const {
              rows: [flag],
            } = await db.query(
              "SELECT workspace_feature_enabled($1,'project_guests') AS enabled",
              [workspace],
            );
            if (!flag.enabled) throw new NotFoundException();
          }
          const { rows } = await db.query(
            "SELECT save_project_guest($1,$2,$3,$4,$5,$6,$7) AS revision",
            [
              workspace,
              project,
              account,
              digest(token),
              revision,
              sections,
              expiry,
            ],
          );
          return rows[0];
        },
        { changeAccess: true },
      ),
    );
  }

  @Get("me/guest-projects") mine(@Req() req: Request) {
    return transaction(async (db) => {
      await currentUser(db, session(req));
      const { rows } = await db.query(
        "SELECT list_my_guest_projects() AS items",
      );
      return rows[0];
    });
  }

  @Get("me/guest-projects/:workspace/:project") read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
  ) {
    return guestCommand(() =>
      transaction(async (db) => {
        await currentUser(db, session(req));
        const { rows } = await db.query(
          "SELECT read_my_guest_project($1,$2) AS project",
          [workspace, project],
        );
        return rows[0].project;
      }),
    );
  }
}
