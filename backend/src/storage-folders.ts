import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  Query,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { folderError } from "./desk.js";
import { inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";

const folderScopes = ["personal", "workspace", "project"];
const folderClassifications = ["internal", "confidential", "restricted"];

@Controller("workspaces/:workspace/storage/folders")
export class StorageFoldersController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db, user) => {
      const folders = (
        await db.query(
          "SELECT id,name,parent_id,desk,scope,access_mode,project_id,revision,classification,owner_id=$2 AS owned,owner_id=$2 OR access_mode='edit' AS writable FROM storage_folders WHERE workspace_id=$1 ORDER BY lower(name),id",
          [w, user],
        )
      ).rows;
      const projects = (
        await db.query(
          "SELECT p.id,p.name FROM projects p JOIN project_members m ON m.workspace_id=p.workspace_id AND m.project_id=p.id WHERE p.workspace_id=$1 AND m.user_id=$2 ORDER BY p.name,p.id",
          [w, user],
        )
      ).rows;
      const {
        rows: [capabilities],
      } = await db.query(
        `SELECT EXISTS(SELECT FROM workspace_storage_managers WHERE workspace_id=$1 AND user_id=$2) AS "canViewUsage",
          $3::boolean AND can_manage_storage_quota($1) AS "canManageQuota"`,
        [w, user, membershipAdminEnabled],
      );
      return { folders, projects, ...capabilities };
    });
  }
  @Put(":id") save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    body: {
      name: string;
      scope: string;
      project_id?: string | null;
      access_mode: string;
      revision: number;
      classification?: string;
      parent_id?: string | null;
      desk?: boolean;
    },
  ) {
    if (
      typeof body?.name !== "string" ||
      !body.name.trim() ||
      body.name.trim().length > 100 ||
      !folderScopes.includes(body.scope) ||
      !["read", "edit"].includes(body.access_mode) ||
      (body.classification !== undefined &&
        !folderClassifications.includes(body.classification)) ||
      (body.scope === "personal" && body.access_mode !== "read") ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 0 ||
      (body.desk !== undefined &&
        (body.desk !== true || body.scope !== "personal" || body.revision)) ||
      (body.parent_id !== undefined &&
        body.parent_id !== null &&
        (typeof body.parent_id !== "string" || !uuid.test(body.parent_id)))
    )
      throw new BadRequestException();
    const name = body.name.trim(),
      project = body.project_id ?? null;
    if (
      (body.scope === "project") !== (project !== null) ||
      (project !== null && (typeof project !== "string" || !uuid.test(project)))
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "storage",
      async (db, user) => {
        if (
          project &&
          !(
            await db.query(
              "SELECT 1 FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
              [w, project, user],
            )
          ).rowCount
        )
          throw new NotFoundException();
        const current = (
          await db.query(
            "SELECT * FROM storage_folders WHERE workspace_id=$1 AND id=$2",
            [w, id],
          )
        ).rows[0];
        if (current && current.owner_id !== user)
          throw new ForbiddenException();
        const classification =
          body.classification ?? current?.classification ?? "internal";
        const parent =
          (body.parent_id === undefined
            ? current?.parent_id
            : body.parent_id?.toLowerCase()) ?? null;
        // The folder around it decides who opens this one.
        const same = current?.parent_id && current.parent_id === parent;
        if (
          current?.name === name &&
          (same ||
            (current.scope === body.scope &&
              current.access_mode === body.access_mode &&
              current.project_id === (project?.toLowerCase() ?? null) &&
              current.classification === classification &&
              current.parent_id === parent))
        )
          return { id, revision: current.revision };
        if ((current?.revision ?? 0) !== body.revision)
          throw new ConflictException();
        const revision = body.revision + 1;
        if (current)
          await db
            .query(
              "UPDATE storage_folders SET name=$3,scope=$4,access_mode=$5,project_id=$6,revision=$7,classification=$8,parent_id=$9 WHERE workspace_id=$1 AND id=$2",
              [
                w,
                id,
                name,
                body.scope,
                body.access_mode,
                project,
                revision,
                classification,
                parent,
              ],
            )
            .catch(folderError);
        else {
          const result = await db
            .query(
              "INSERT INTO storage_folders(workspace_id,id,owner_id,name,scope,access_mode,project_id,revision,classification,parent_id,desk) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING",
              [
                w,
                id,
                user,
                name,
                body.scope,
                body.access_mode,
                project,
                revision,
                classification,
                parent,
                body.desk ?? false,
              ],
            )
            .catch(folderError);
          if (!result.rowCount) throw new ConflictException();
        }
        await db.query(
          `INSERT INTO storage_folder_events(workspace_id,folder_id,revision,actor_id,scope,access_mode,project_id)
           SELECT workspace_id,id,revision,$3,scope,access_mode,project_id FROM storage_folders WHERE workspace_id=$1 AND id=$2`,
          [w, id, user],
        );
        return { id, revision };
      },
      { changeAccess: true },
    );
  }
}

@Controller("workspaces/:workspace/storage")
export class StorageUsageController {
  @Get("search") search(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("q") q: unknown,
    @Query("after") after: unknown,
    @Query("scope") scope?: unknown,
  ) {
    return this.findFiles(req, w, q, after, scope, false);
  }

  @Get("trash") trash(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("q") q: unknown,
    @Query("after") after: unknown,
    @Query("scope") scope?: unknown,
  ) {
    return this.findFiles(req, w, q === undefined ? "" : q, after, scope, true);
  }

  private findFiles(
    req: Request,
    w: string,
    q: unknown,
    after: unknown,
    scope: unknown,
    trash: boolean,
  ) {
    if (
      typeof q !== "string" ||
      q.length > 160 ||
      q.includes("\0") ||
      (scope !== undefined &&
        (typeof scope !== "string" || !folderScopes.includes(scope))) ||
      (after !== undefined && (typeof after !== "string" || !uuid.test(after)))
    )
      throw new BadRequestException();
    const availability = trash
      ? "a.trashed_at IS NOT NULL AND NOT a.purging AND can_access_folder(a.workspace_id,a.folder_id,true)"
      : "a.trashed_at IS NULL";
    const metadata = trash
      ? `,a.file_revision,a.size_bytes,a.trashed_at,a.version_number,
         coalesce(a.trashed_at+storage_class_retention(p,f.classification)<=now(),false) AS can_purge`
      : "";
    const policy = trash
      ? "JOIN workspace_storage_policies p ON p.workspace_id=a.workspace_id"
      : "";
    const content = trash
      ? ""
      : " OR (f.classification<>'restricted' AND a.search_document @@ plainto_tsquery('simple',$2))";
    return inWorkspace(session(req), w, "storage", async (db) => {
      const rows = (
        await db.query(
          `SELECT a.id,a.filename,a.folder_id,f.name AS folder${metadata}
           FROM note_attachments a JOIN storage_folders f ON f.workspace_id=a.workspace_id AND f.id=a.folder_id
           ${policy}
           WHERE a.workspace_id=$1 AND a.ready AND ${availability}
             AND ($3::uuid IS NULL OR a.id>$3) AND ($4::text IS NULL OR f.scope=$4)
             AND (strpos(lower(a.filename),lower($2))>0 OR strpos(lower(f.name),lower($2))>0${content})
           ORDER BY a.id LIMIT 51`,
          [w, q.trim(), after ?? null, scope ?? null],
        )
      ).rows;
      return {
        files: rows.slice(0, 50),
        next: rows.length > 50 ? rows[49].id : null,
      };
    });
  }
  @Get("usage") get(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db) => {
      const usage = (
        await db.query(
          `WITH changes AS (
        SELECT day::text AS day,delta_bytes::text AS delta_bytes,sum(delta_bytes) OVER(ORDER BY day)::text AS used_bytes
        FROM storage_usage_days WHERE workspace_id=$1
      ) SELECT u.used_bytes,u.quota_bytes,u.categories,coalesce((
        SELECT jsonb_agg(to_jsonb(c) ORDER BY day DESC) FROM changes c
        WHERE c.day::date >= (now() AT TIME ZONE 'UTC')::date-29
      ),'[]'::jsonb) AS days FROM managed_attachment_usage_details($1) u`,
          [w],
        )
      ).rows[0];
      if (!usage) throw new ForbiddenException();
      return usage;
    });
  }
}
