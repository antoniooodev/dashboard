import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { inWorkspaceGovernance } from "./platform-workspaces.js";

@Controller("platform/ownership")
export class PlatformOwnershipController {
  @Get() read(@Req() req: Request) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT read_platform_ownership($1) AS ownership",
        [token],
      );
      return rows[0].ownership;
    });
  }

  @Put() change(
    @Req() req: Request,
    @Body()
    body: { action?: unknown; revision?: unknown; nominee_id?: unknown } | null,
  ) {
    const key = req.get("idempotency-key");
    const { action, revision, nominee_id: nominee } = body ?? {};
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (field) => !["action", "revision", "nominee_id"].includes(field),
      ) ||
      !key ||
      !uuid.test(key) ||
      (action !== "offer" && action !== "accept" && action !== "cancel") ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 1 ||
      revision > 2147483647 ||
      (action === "offer"
        ? typeof nominee !== "string" || !uuid.test(nominee)
        : nominee !== undefined)
    )
      throw new BadRequestException("Invalid ownership command");

    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT change_platform_ownership($1,$2,$3,$4,$5) AS receipt",
        [token, key, revision, action, nominee ?? null],
      );
      return rows[0].receipt;
    });
  }
}
