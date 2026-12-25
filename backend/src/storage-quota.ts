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
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

function quotaError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT400") throw new BadRequestException();
    if (error.code === "PT409") throw new ConflictException();
    if (error.code === "PT422")
      throw new UnprocessableEntityException(
        "Quota outside the charged byte or delegation limits",
      );
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
  }
  throw error;
}

@Controller("workspaces/:workspace/storage/quota")
export class StorageQuotaController {
  @Get() get(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "storage",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query(
            "SELECT quota_bytes::text,used_bytes::text,max_quota_bytes::text,revision FROM read_storage_quota($1,$2)",
            [workspace, digest(token)],
          )
          .catch(quotaError);
        if (!rows[0]) throw new ForbiddenException();
        return rows[0];
      },
      { recordActivity: false },
    );
  }

  @Put() change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { quota_bytes?: unknown; revision?: unknown } | null,
  ) {
    if (
      typeof body?.quota_bytes !== "string" ||
      !/^[1-9][0-9]{0,18}$/.test(body.quota_bytes) ||
      BigInt(body.quota_bytes) > 9223372036854775807n ||
      typeof body.revision !== "number" ||
      !Number.isInteger(body.revision) ||
      body.revision < 0 ||
      body.revision > 2147483647 ||
      Object.keys(body).some(
        (key) => key !== "quota_bytes" && key !== "revision",
      )
    )
      throw new BadRequestException();
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "storage",
      async (db) => {
        if (!membershipAdminEnabled) throw new ForbiddenException();
        const { rows } = await db
          .query(
            "SELECT quota_bytes::text,used_bytes::text,max_quota_bytes::text,revision FROM change_storage_quota($1,$2,$3,$4)",
            [workspace, digest(token), body.quota_bytes, body.revision],
          )
          .catch(quotaError);
        return rows[0];
      },
      { changeAccess: true },
    );
  }
}
