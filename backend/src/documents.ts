import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

const pageSize = 50;
const cursorFormat =
  /^(20\d\d-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z)~((?:note|file):[0-9a-f-]{36})$/;

function optional(value: unknown, valid: (text: string) => boolean) {
  if (value === undefined) return null;
  if (typeof value !== "string" || !valid(value))
    throw new BadRequestException();
  return value;
}
const isId = (value: string) => uuid.test(value);

/**
 * Active notes and library files that the caller can read, newest first.
 * Row policies and the note view decide what is readable, as they do in the
 * Notes and Storage operations.
 */
@Controller("workspaces/:workspace/documents")
export class DocumentsController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("q") q?: unknown,
    @Query("kind") kind?: unknown,
    @Query("project") project?: unknown,
    @Query("folder") folder?: unknown,
    @Query("favorite") favorite?: unknown,
    @Query("before") before?: unknown,
  ) {
    const query = optional(
      q,
      (text) => text.length <= 160 && !text.includes("\0"),
    );
    const only = optional(kind, (text) => text === "note" || text === "file");
    const projectId = optional(project, isId);
    const folderId = optional(folder, isId);
    const favorites = optional(favorite, (text) => text === "true") !== null;
    const cursor = cursorFormat.exec(
      optional(
        before,
        (text) =>
          cursorFormat.test(text) &&
          !Number.isNaN(Date.parse(text.slice(0, 27))),
      ) ?? "",
    );
    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user, modules) => {
        if (!modules.notes && !modules.storage) throw new ForbiddenException();
        const { rows } = await db.query<{ id: string; at: string }>(
          `WITH entries AS (
             SELECT 'note:' || n.id AS key,'note' AS kind,n.id,n.title,n.updated_at AS at,p.project_id,n.owned AS own,
               jsonb_build_object('favorite',n.favorite,'tags',n.tags,'parent',parent.title,
                 'scope',CASE WHEN n.owned THEN coalesce(s.scope,'private') END,
                 'excerpt',left(regexp_replace(n.content,'\\s+',' ','g'),160)) AS detail
             FROM visible_note_pages n
             LEFT JOIN visible_project_notes p ON (p.workspace_id,p.id)=(n.workspace_id,n.id)
             LEFT JOIN note_sharing s ON (s.workspace_id,s.page_id)=(n.workspace_id,n.id)
             LEFT JOIN visible_note_pages parent ON (parent.workspace_id,parent.id)=(n.workspace_id,n.parent_id)
             WHERE $2::boolean AND n.workspace_id=$1 AND NOT n.archived AND (NOT $8::boolean OR n.favorite)
               AND ($5::text IS NULL OR strpos(lower(n.title),lower($5))>0 OR strpos(lower(n.content),lower($5))>0
                 OR EXISTS (SELECT FROM unnest(n.tags) tag WHERE strpos(lower(tag),lower($5))>0))
             UNION ALL
             SELECT 'file:' || a.id,'file',a.id,a.filename,coalesce(a.replaced_at,a.reserved_at),f.project_id,a.owner_id=$4,
               jsonb_build_object('folder_id',f.id,'folder',f.name,'scope',f.scope,'size_bytes',a.size_bytes)
             FROM note_attachments a JOIN storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
             WHERE $3::boolean AND a.workspace_id=$1 AND a.ready AND a.trashed_at IS NULL AND NOT $8::boolean
               AND ($5::text IS NULL OR strpos(lower(a.filename),lower($5))>0 OR strpos(lower(f.name),lower($5))>0
                 OR (f.classification<>'restricted' AND a.search_document @@ plainto_tsquery('simple',$5)))
           )
           SELECT kind,id,title,to_char(at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,project_id,own,detail
           FROM entries
           WHERE ($6::uuid IS NULL OR project_id=$6) AND ($7::uuid IS NULL OR (detail->>'folder_id')::uuid=$7)
             AND ($9::text IS NULL OR kind=$9)
             AND ($10::timestamptz IS NULL OR (at,key COLLATE "C")<($10,$11::text COLLATE "C"))
           ORDER BY entries.at DESC,key COLLATE "C" DESC LIMIT $12::integer`,
          [
            workspace,
            modules.notes,
            modules.storage,
            user,
            query?.trim() || null,
            projectId,
            folderId,
            favorites,
            only,
            cursor?.[1] ?? null,
            cursor?.[2] ?? null,
            pageSize + 1,
          ],
        );
        const items = rows.slice(0, pageSize) as ((typeof rows)[number] & {
          kind: string;
        })[];
        const last = items.at(-1);
        return {
          items,
          next:
            rows.length > pageSize && last
              ? `${last.at}~${last.kind}:${last.id}`
              : null,
        };
      },
    );
  }
}
