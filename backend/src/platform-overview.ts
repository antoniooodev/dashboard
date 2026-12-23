import {
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { currentUser, digest, transaction } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

@Controller("platform/overview")
export class PlatformOverviewController {
  @Get() read(@Req() req: Request) {
    const token = session(req);
    return transaction(async (db) => {
      await currentUser(db, token, false);
      if (!membershipAdminEnabled) throw new ForbiddenException();
      try {
        const {
          rows: [{ snapshot }],
        } = await db.query("SELECT read_platform_overview($1) AS snapshot", [
          digest(token),
        ]);
        return snapshot;
      } catch (error) {
        if (error instanceof Error && "code" in error) {
          if (error.code === "42501") throw new ForbiddenException();
          if (error.code === "PT428")
            throw new HttpException(
              "Recent multifactor authentication required",
              428,
            );
        }
        throw error;
      }
    });
  }
}
