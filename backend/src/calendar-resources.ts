import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { calendarRange, expectedVersion, utcInstant } from "./calendar.js";
import { field, uuid } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";

type ResourceInput = {
  name?: unknown;
  kind?: unknown;
  location?: unknown;
  active?: unknown;
  revision?: unknown;
};

function commandError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400") throw new BadRequestException();
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409" || error.code === "23505")
      throw new ConflictException();
    if (error.code === "PT428")
      throw new HttpException("Recent MFA required", 428);
  }
  throw error;
}

@Controller("workspaces/:workspace/calendar/resources")
export class CalendarResourcesController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) => {
        const { rows } = await db
          .query("SELECT * FROM read_calendar_resources($1)", [workspace])
          .catch(commandError);
        const {
          rows: [authority],
        } = await db.query(
          "SELECT can_manage_calendar_resources($1) AS can_manage",
          [workspace],
        );
        return { resources: rows, can_manage: authority.can_manage };
      },
      { recordActivity: false },
    );
  }

  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: ResourceInput | null,
  ) {
    return this.save(req, workspace, null, body);
  }

  @Put(":resource") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("resource", ParseUUIDPipe) resource: string,
    @Body() body: ResourceInput | null,
  ) {
    return this.save(req, workspace, resource, body);
  }

  private save(
    req: Request,
    workspace: string,
    resource: string | null,
    body: ResourceInput | null,
  ) {
    const name = field(body, "name", 120);
    if (
      !body ||
      (body.kind !== "room" && body.kind !== "equipment") ||
      typeof body.location !== "string" ||
      body.location.length > 200 ||
      name.includes("\0") ||
      body.location.includes("\0") ||
      (resource !== null && typeof body.active !== "boolean")
    )
      throw new BadRequestException();
    const revision = resource === null ? null : expectedVersion(body.revision);
    const location = body.location.trim();
    const token = session(req);
    return inWorkspace(token, workspace, "calendar", async (db) => {
      const { rows } = await db
        .query("SELECT save_calendar_resource($1,$2,$3,$4,$5,$6,$7,$8) AS id", [
          workspace,
          resource,
          revision,
          name,
          body.kind,
          location,
          body.active ?? true,
          digest(token),
        ])
        .catch(commandError);
      return rows[0];
    });
  }

  @Get(":resource/bookings") availability(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("resource", ParseUUIDPipe) resource: string,
    @Query("from") from: unknown,
    @Query("to") to: unknown,
  ) {
    const [first, last] = calendarRange(from, to);
    return inWorkspace(
      session(req),
      workspace,
      "calendar",
      async (db) =>
        (
          await db
            .query(
              "SELECT * FROM read_calendar_resource_bookings($1,$2,$3,$4)",
              [workspace, resource, first, last],
            )
            .catch(commandError)
        ).rows,
      { recordActivity: false },
    );
  }

  @Post(":resource/bookings") book(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("resource", ParseUUIDPipe) resource: string,
    @Headers("idempotency-key") key: string | undefined,
    @Body() body: { starts_at?: unknown; ends_at?: unknown } | null,
  ) {
    const first = utcInstant(body?.starts_at);
    const last = utcInstant(body?.ends_at);
    if (first >= last || !key || !uuid.test(key))
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      const { rows } = await db
        .query("SELECT book_calendar_resource($1,$2,$3,$4,$5) AS id", [
          workspace,
          resource,
          key,
          first,
          last,
        ])
        .catch(commandError);
      return rows[0];
    });
  }

  @Delete(":resource/bookings/:booking")
  @HttpCode(204)
  cancel(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("resource", ParseUUIDPipe) resource: string,
    @Param("booking", ParseUUIDPipe) booking: string,
  ) {
    return inWorkspace(session(req), workspace, "calendar", async (db) => {
      await db
        .query("SELECT cancel_calendar_resource_booking($1,$2,$3)", [
          workspace,
          resource,
          booking,
        ])
        .catch(commandError);
    });
  }
}
