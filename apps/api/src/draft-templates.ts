import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { field } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { noteDraftValues } from "./notes.js";
import { projectFields } from "./projects.js";
import { taskFields } from "./task-fields.js";

function templateScope(kind: string) {
  if (kind === "task") return "tasks";
  if (kind === "project") return "projects";
  if (kind === "note") return "notes";
  throw new BadRequestException("Unknown template kind");
}

function definition(kind: string, value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestException();
  if (kind === "note") {
    const { title, content, tags, blocks } = noteDraftValues(value);
    return {
      title,
      content: blocks ? "" : content,
      tags: tags ?? [],
      blocks: blocks ? JSON.parse(blocks) : null,
    };
  }
  if (kind === "task") {
    const data = taskFields({
      ...value,
      project_id: "00000000-0000-0000-0000-000000000000",
      due: "2000-01-01",
      starts_on: null,
    });
    return {
      title: data.title,
      priority: data.priority,
      description: data.description ?? "",
      tags: data.tags ?? [],
      checklist: (data.checklist ?? []).map(({ text }) => text),
      milestone: data.milestone ?? false,
      estimated_minutes: data.estimatedMinutes ?? null,
    };
  }
  const { name, category, color, description } = projectFields({
    ...value,
    code: undefined,
    starts_on: null,
    ends_on: null,
    workspace_team_id: null,
    status: "planned",
  });
  return { name, category, color, description };
}

@Controller("workspaces/:workspace/templates/:kind")
export class DraftTemplatesController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      templateScope(kind),
      async (db, user) => {
        const { rows } = await db.query(
          `SELECT id,name,fields FROM draft_templates
        WHERE workspace_id=$1 AND owner_id=$2 AND kind=$3 ORDER BY name,id`,
          [workspace, user, kind],
        );
        return rows;
      },
    );
  }

  @Put(":id") save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { name?: unknown; fields?: unknown } | null,
  ) {
    const scope = templateScope(kind);
    const name = field(body, "name", 160);
    if (/[\p{Cc}\p{Surrogate}]/u.test(name))
      throw new BadRequestException("Invalid template name");
    const fields = JSON.stringify(definition(kind, body?.fields));
    return inWorkspace(session(req), workspace, scope, async (db, user) => {
      const {
        rows: [size],
      } = await db.query(
        "SELECT octet_length($1::jsonb::text)<=20000 AS fits",
        [fields],
      );
      if (!size.fits) throw new BadRequestException("Template is too large");
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text||$2::uuid::text||$3::text,7182))",
        [workspace, user, kind],
      );
      const {
        rows: [existing],
      } = await db.query(
        `SELECT id,name,fields, name=$5 AND fields=$6::jsonb AS unchanged
        FROM draft_templates WHERE workspace_id=$1 AND owner_id=$2 AND kind=$3 AND id=$4`,
        [workspace, user, kind, id, name, fields],
      );
      if (existing) {
        if (!existing.unchanged)
          throw new ConflictException("Template request key changed");
        return {
          id: existing.id,
          name: existing.name,
          fields: existing.fields,
        };
      }
      const {
        rows: [saved],
      } = await db.query(
        `INSERT INTO draft_templates(workspace_id,owner_id,kind,id,name,fields)
        SELECT $1,$2,$3,$4,$5,$6 WHERE (SELECT count(*) FROM draft_templates WHERE workspace_id=$1 AND owner_id=$2 AND kind=$3)<50
        ON CONFLICT DO NOTHING RETURNING id,name,fields`,
        [workspace, user, kind, id, name, fields],
      );
      if (!saved)
        throw new ConflictException(
          "Template name is in use or the limit has been reached",
        );
      return saved;
    });
  }

  @Delete(":id") @HttpCode(204) async remove(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    await inWorkspace(
      session(req),
      workspace,
      templateScope(kind),
      async (db, user) => {
        await db.query(
          "DELETE FROM draft_templates WHERE workspace_id=$1 AND owner_id=$2 AND kind=$3 AND id=$4",
          [workspace, user, kind, id],
        );
      },
    );
  }
}
