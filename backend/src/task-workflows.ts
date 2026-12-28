import {
  Body,
  Controller,
  HttpException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { digest, inWorkspace } from "./database.js";
import { session } from "./identity.js";

@Controller("workspaces/:workspace/tasks/workflow")
export class TaskWorkflowController {
  @Put() save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { revision?: unknown; blocked_transitions?: unknown } | null,
  ) {
    const revision = body?.revision;
    const blocked = body?.blocked_transitions;
    if (
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647 ||
      !Array.isArray(blocked) ||
      blocked.length > 30 ||
      blocked.some(
        (value) =>
          typeof value !== "string" ||
          value.length > 23 ||
          value.includes("\0"),
      )
    )
      throw new HttpException("Invalid task workflow", 400);
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "tasks",
      async (db) => {
        try {
          const { rows } = await db.query(
            "SELECT * FROM change_task_workflow($1,$2,$3,$4)",
            [workspace, digest(token), revision, blocked],
          );
          return rows[0];
        } catch (reason) {
          if (reason instanceof Error && "code" in reason) {
            if (reason.code === "42501")
              throw new HttpException("Workflow management denied", 403);
            if (reason.code === "PT428")
              throw new HttpException(
                "Recent multifactor authentication required",
                428,
              );
            if (reason.code === "PT409")
              throw new HttpException("Task workflow changed", 409);
            if (reason.code === "PT400")
              throw new HttpException("Invalid task transitions", 400);
          }
          throw reason;
        }
      },
      { changeAccess: true },
    );
  }
}
