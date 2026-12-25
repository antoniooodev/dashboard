import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { inWorkspaceGovernance } from "./platform-workspaces.js";

@Controller("platform/operations")
export class AwaitingOperationsController {
  @Get("awaiting") list(@Req() req: Request) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT list_awaiting_workspace_operations($1) AS items",
        [token],
      );
      return { items: rows[0].items };
    });
  }
}

@Controller("platform/workspaces/:workspace/operations")
export class WorkspaceOperationsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT list_workspace_operations($1,$2) AS result",
        [workspace, token],
      );
      const { result } = rows[0];
      if (!result.can_request) return result;
      const evidence = await db.query(
        "SELECT read_workspace_restore_evidence($1,$2) AS evidence",
        [workspace, token],
      );
      return { ...result, restore_evidence: evidence.rows[0].evidence };
    });
  }

  @Post(":operation") requestOperation(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("operation", ParseUUIDPipe) operation: string,
    @Body() input: { kind?: unknown; evidence_id?: unknown } | null,
  ) {
    const kind = input?.kind;
    const evidence = input?.evidence_id ?? null;
    if (
      typeof kind !== "string" ||
      !["export", "restore", "decommission"].includes(kind) ||
      (kind === "restore") !== (evidence !== null) ||
      (evidence !== null &&
        (typeof evidence !== "string" ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(evidence)))
    )
      throw new BadRequestException("Invalid workspace operation");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT request_workspace_operation($1,$2,$3,$4,$5) AS id",
        [workspace, token, operation, kind, evidence],
      );
      return rows[0];
    });
  }

  @Post(":operation/review") review(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("operation", ParseUUIDPipe) operation: string,
    @Body() input: { approved?: unknown } | null,
  ) {
    if (typeof input?.approved !== "boolean")
      throw new BadRequestException("Invalid decision");
    return inWorkspaceGovernance(req, async (db, token) => {
      const { rows } = await db.query(
        "SELECT review_workspace_operation($1,$2,$3,$4) AS id",
        [workspace, token, operation, input.approved],
      );
      return rows[0];
    });
  }
}
