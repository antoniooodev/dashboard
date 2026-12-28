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
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { field } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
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

function sharedTemplateScope(kind: string) {
  const module = templateScope(kind);
  if (module === "notes") throw new NotFoundException();
  return module;
}

async function requirePublisher(
  db: PoolClient,
  workspace: string,
  module: string,
  token: string,
) {
  try {
    await db.query("SELECT require_workspace_template_publisher($1,$2,$3)", [
      workspace,
      module,
      digest(token),
    ]);
  } catch (reason) {
    if (reason instanceof Error && "code" in reason) {
      if (reason.code === "42501") throw new ForbiddenException();
      if (reason.code === "PT428")
        throw new HttpException(
          "Recent multifactor authentication required",
          428,
        );
    }
    throw reason;
  }
}

function templateValues(
  kind: string,
  body: { name?: unknown; fields?: unknown } | null,
) {
  const name = field(body, "name", 160);
  if (/[\p{Cc}\p{Surrogate}]/u.test(name))
    throw new BadRequestException("Invalid template name");
  // A cut emoji becomes the replacement character, as it does in a saved page.
  const fields = JSON.stringify(
    definition(kind, body?.fields),
    (_key, value) =>
      typeof value === "string"
        ? value.replace(/\p{Surrogate}/gu, "\ufffd")
        : value,
  );
  return { name, fields };
}

async function requireTemplateSize(db: PoolClient, fields: string) {
  const {
    rows: [size],
  } = await db.query("SELECT octet_length($1::jsonb::text)<=20000 AS fits", [
    fields,
  ]);
  if (!size.fits) throw new BadRequestException("Template is too large");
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
  const { name, category, color, description, shape } = projectFields({
    ...value,
    code: undefined,
    starts_on: null,
    ends_on: null,
    workspace_team_id: null,
    status: "planned",
  });
  return { name, category, color, description, ...(shape && { shape }) };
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
    const { name, fields } = templateValues(kind, body);
    return inWorkspace(session(req), workspace, scope, async (db, user) => {
      await requireTemplateSize(db, fields);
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

  @Get("shared") sharedList(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
  ) {
    const module = sharedTemplateScope(kind);
    return inWorkspace(session(req), workspace, module, async (db) => {
      const { rows } = await db.query(
        "SELECT id,name FROM workspace_draft_templates WHERE workspace_id=$1 AND kind=$2 AND revoked_at IS NULL ORDER BY name,id",
        [workspace, kind],
      );
      const {
        rows: [authority],
      } = await db.query(
        "SELECT can_publish_workspace_templates($1,$2) AS can_publish",
        [workspace, module],
      );
      return { items: rows, can_publish: authority.can_publish };
    });
  }

  @Get("shared/:id") sharedDetail(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      sharedTemplateScope(kind),
      async (db) => {
        const {
          rows: [template],
        } = await db.query(
          "SELECT id,name,fields FROM workspace_draft_templates WHERE workspace_id=$1 AND kind=$2 AND id=$3 AND revoked_at IS NULL",
          [workspace, kind, id],
        );
        if (!template) throw new NotFoundException();
        return template;
      },
    );
  }

  @Put("shared/:id") publish(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { name?: unknown; fields?: unknown } | null,
  ) {
    const module = sharedTemplateScope(kind);
    const token = session(req);
    const { name, fields } = templateValues(kind, body);
    return inWorkspace(
      token,
      workspace,
      module,
      async (db, user) => {
        await requirePublisher(db, workspace, module, token);
        await requireTemplateSize(db, fields);
        const {
          rows: [existing],
        } = await db.query(
          `SELECT name=$4 AND fields=$5::jsonb AND published_by=$6 AND revoked_at IS NULL AS unchanged
         FROM workspace_draft_templates WHERE workspace_id=$1 AND kind=$2 AND id=$3`,
          [workspace, kind, id, name, fields, user],
        );
        if (existing) {
          if (!existing.unchanged)
            throw new ConflictException("Template request key changed");
          return { id };
        }
        const { rowCount } = await db.query(
          `INSERT INTO workspace_draft_templates(workspace_id,kind,id,name,fields,published_by)
         SELECT $1,$2,$3,$4,$5,$6 WHERE (
           SELECT count(*) FROM workspace_draft_templates WHERE workspace_id=$1 AND kind=$2 AND revoked_at IS NULL
         ) < 50 ON CONFLICT DO NOTHING`,
          [workspace, kind, id, name, fields, user],
        );
        if (!rowCount)
          throw new ConflictException(
            "Template name is in use or the limit has been reached",
          );
        return { id };
      },
      { changeAccess: true },
    );
  }

  @Delete("shared/:id") @HttpCode(204) async revoke(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("kind") kind: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const module = sharedTemplateScope(kind);
    const token = session(req);
    await inWorkspace(
      token,
      workspace,
      module,
      async (db, user) => {
        await requirePublisher(db, workspace, module, token);
        await db.query(
          `UPDATE workspace_draft_templates SET name=NULL,fields=NULL,revoked_by=$4,revoked_at=clock_timestamp()
         WHERE workspace_id=$1 AND kind=$2 AND id=$3 AND revoked_at IS NULL`,
          [workspace, kind, id, user],
        );
      },
      { changeAccess: true },
    );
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
