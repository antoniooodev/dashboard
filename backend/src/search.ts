import {
  BadRequestException,
  Controller,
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
import { meetingsConfigured } from "./meeting-media.js";

const pageSize = 30;
const types = [
  "all",
  "projects",
  "tasks",
  "notes",
  "files",
  "meetings",
  "messages",
];

function readCursor(input: unknown, type: number) {
  if (input === undefined) return [0, null] as const;
  if (typeof input !== "string" || input.length !== 38 || input[1] !== ":")
    throw new BadRequestException();
  const rank = Number(input[0]);
  const id = input.slice(2);
  if (
    !(rank >= 1 && rank < types.length) ||
    (type && type !== rank) ||
    !uuid.test(id)
  )
    throw new BadRequestException();
  return [rank, id] as const;
}

@Controller("workspaces/:workspace/search")
export class SearchController {
  @Get() search(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("q") input: unknown,
    @Query("type") resultType: unknown,
    @Query("after") after: unknown,
  ) {
    const query = input === undefined ? "" : input;
    if (
      typeof query !== "string" ||
      query.length > 160 ||
      /[\0\p{Surrogate}]/u.test(query) ||
      (resultType !== undefined && typeof resultType !== "string")
    )
      throw new BadRequestException();
    const type = types.indexOf(resultType ?? "all");
    if (type < 0) throw new BadRequestException();
    const [previousType, previousId] = readCursor(after, type);

    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user, modules) => {
        const { rows } = await db.query(
          `WITH matches AS (
          SELECT 1 AS rank,p.id,jsonb_build_object('kind','project','id',p.id,'title',p.name,
            'code',p.code) AS item
          FROM projects p WHERE p.workspace_id=$1 AND $4 AND
            (strpos(lower(p.name),lower($2))>0 OR strpos(lower(p.code),lower($2))>0 OR strpos(lower(p.description),lower($2))>0)
          UNION ALL
          SELECT 2,t.id,jsonb_build_object('kind','task','id',t.id,'title',t.title,
            'shared',t.shared,'project_id',t.project_id,'due',t.due,'priority',t.priority,
            'done',t.completed_at IS NOT NULL,'version',t.version,
            'status',CASE WHEN t.completed_at IS NULL THEN t.uncompleted_status ELSE 'done' END,
            'editable',coalesce(NOT t.shared OR t.assignee_id=$3,false))
          FROM tasks t WHERE t.workspace_id=$1 AND $5 AND
            (strpos(lower(t.title),lower($2))>0 OR strpos(lower(t.description),lower($2))>0 OR
              EXISTS(SELECT FROM unnest(t.tags) tag WHERE strpos(lower(tag),lower($2))>0))
          UNION ALL
          SELECT 3,n.id,jsonb_build_object('kind','note','id',n.id,'title',n.title,'owned',n.owned)
          FROM visible_note_pages n WHERE n.workspace_id=$1 AND $6 AND NOT n.archived AND
            (strpos(lower(n.title),lower($2))>0 OR strpos(lower(n.content),lower($2))>0 OR
              EXISTS(SELECT FROM unnest(n.tags) tag WHERE strpos(lower(tag),lower($2))>0))
          UNION ALL
          SELECT 4,a.id,jsonb_build_object('kind','file','id',a.id,'title',a.filename,
            'folder',f.name,'downloadPath','/api/v1/workspaces/' || a.workspace_id ||
              CASE WHEN a.folder_id IS NOT NULL THEN '/storage/folders/' || a.folder_id || '/files/'
                WHEN a.task_id IS NOT NULL THEN '/tasks/' || a.task_id || '/attachments/'
                ELSE '/notes/' || a.page_id || '/attachments/' END || a.id)
          FROM note_attachments a LEFT JOIN storage_folders f ON f.workspace_id=a.workspace_id AND f.id=a.folder_id
          WHERE a.workspace_id=$1 AND $7 AND a.ready AND a.trashed_at IS NULL AND
            (f.id IS NOT NULL OR can_access_task_attachment(a.workspace_id,a.task_id,false) OR
              EXISTS (SELECT FROM visible_note_pages n WHERE n.workspace_id=a.workspace_id AND n.id=a.page_id AND NOT n.archived)) AND
            (strpos(lower(a.filename),lower($2))>0 OR strpos(lower(f.name),lower($2))>0 OR
              (f.classification<>'restricted' AND a.search_document @@ plainto_tsquery('simple',$2)))
          UNION ALL
          SELECT 5,m.id,jsonb_build_object('kind','meeting','id',m.id,'title',m.title)
          FROM search_meetings($1,$2,CASE WHEN $9::int=5 THEN $8::uuid END) m WHERE $11
          UNION ALL
          SELECT 6,m.id,jsonb_build_object('kind','message','id',m.id,'title',m.excerpt,
            'thread_id',m.thread_id,'sequence',m.seq,'thread_title',m.thread_title)
          FROM search_chat_messages($1,$2,CASE WHEN $9::int=6 THEN $8::uuid END) m WHERE $12
        )
        SELECT rank,id,item FROM matches
        WHERE $8::uuid IS NULL OR (rank,id)>($9::int,$8::uuid)
        ORDER BY rank,id LIMIT $10`,
          [
            workspace,
            query.trim(),
            user,
            modules.projects && (type === 0 || type === 1),
            modules.tasks && (type === 0 || type === 2),
            modules.notes && (type === 0 || type === 3),
            modules.storage && (type === 0 || type === 4),
            previousId,
            previousType,
            pageSize + 1,
            meetingsConfigured &&
              modules.meetings &&
              (type === 0 || type === 5),
            modules.chat && (type === 0 || type === 6),
          ],
        );
        const page = rows.slice(0, pageSize);
        const last = page.at(-1);
        return {
          items: page.map((row) => row.item),
          next: rows.length > pageSize ? `${last.rank}:${last.id}` : null,
        };
      },
    );
  }
}
