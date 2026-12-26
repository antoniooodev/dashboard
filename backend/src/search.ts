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
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";
import { meetingsConfigured } from "./meeting-media.js";
import { readSnapshot, summary } from "./warehouse.js";
import { searchArticles } from "./warehouse-search.js";

const pageSize = 30;
// The position of a type is its rank in cursors, so new types go last.
const types = [
  "all",
  "projects",
  "tasks",
  "notes",
  "files",
  "meetings",
  "messages",
  "events",
  "articles",
];
const events = types.indexOf("events");
const articles = types.indexOf("articles");

function readQuery(input: unknown) {
  if (
    typeof input !== "string" ||
    input.length > 160 ||
    /[\0\p{Surrogate}]/u.test(input)
  )
    throw new BadRequestException();
  return input.trim();
}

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

/**
 * Readable matches of the types in $4. Row policies, views and the functions
 * of Meetings and Chat decide what is readable. $5 and $6 are the cursor.
 */
const matches = `WITH matches AS (
  SELECT 1 AS rank,p.id,jsonb_build_object('kind','project','id',p.id,'title',p.name,
    'code',p.code,'excerpt',search_excerpt(p.description,$2)) AS item
  FROM projects p WHERE p.workspace_id=$1 AND 1=ANY($4::int[]) AND
    (strpos(lower(p.name),lower($2))>0 OR strpos(lower(p.code),lower($2))>0 OR strpos(lower(p.description),lower($2))>0)
  UNION ALL
  SELECT 2,t.id,jsonb_build_object('kind','task','id',t.id,'title',t.title,
    'shared',t.shared,'project_id',t.project_id,'due',t.due,'priority',t.priority,
    'done',t.completed_at IS NOT NULL,'version',t.version,
    'status',CASE WHEN t.completed_at IS NULL THEN t.uncompleted_status ELSE 'done' END,
    'editable',coalesce(NOT t.shared OR t.assignee_id=$3,false),
    'excerpt',search_excerpt(t.description,$2))
  FROM tasks t WHERE t.workspace_id=$1 AND 2=ANY($4::int[]) AND
    (strpos(lower(t.title),lower($2))>0 OR strpos(lower(t.description),lower($2))>0 OR
      EXISTS(SELECT FROM unnest(t.tags) tag WHERE strpos(lower(tag),lower($2))>0))
  UNION ALL
  SELECT 3,n.id,jsonb_build_object('kind','note','id',n.id,'title',n.title,'owned',n.owned,
    'project_id',p.project_id,'excerpt',search_excerpt(n.content,$2))
  FROM visible_note_pages n LEFT JOIN visible_project_notes p ON (p.workspace_id,p.id)=(n.workspace_id,n.id)
  WHERE n.workspace_id=$1 AND 3=ANY($4::int[]) AND NOT n.archived AND
    (strpos(lower(n.title),lower($2))>0 OR strpos(lower(n.content),lower($2))>0 OR
      EXISTS(SELECT FROM unnest(n.tags) tag WHERE strpos(lower(tag),lower($2))>0))
  UNION ALL
  SELECT 4,a.id,jsonb_build_object('kind','file','id',a.id,'title',a.filename,
    'folder',f.name,'project_id',coalesce(f.project_id,t.project_id,p.project_id),'parent',coalesce(t.title,n.title),
    'downloadPath','/api/v1/workspaces/' || a.workspace_id ||
      CASE WHEN a.folder_id IS NOT NULL THEN '/storage/folders/' || a.folder_id || '/files/'
        WHEN a.task_id IS NOT NULL THEN '/tasks/' || a.task_id || '/attachments/'
        ELSE '/notes/' || a.page_id || '/attachments/' END || a.id)
  FROM note_attachments a LEFT JOIN storage_folders f ON f.workspace_id=a.workspace_id AND f.id=a.folder_id
  LEFT JOIN tasks t ON t.workspace_id=a.workspace_id AND t.id=a.task_id
  LEFT JOIN visible_note_pages n ON n.workspace_id=a.workspace_id AND n.id=a.page_id AND NOT n.archived
  LEFT JOIN visible_project_notes p ON (p.workspace_id,p.id)=(n.workspace_id,n.id)
  WHERE a.workspace_id=$1 AND 4=ANY($4::int[]) AND a.ready AND a.trashed_at IS NULL AND
    (f.id IS NOT NULL OR can_access_task_attachment(a.workspace_id,a.task_id,false) OR n.id IS NOT NULL) AND
    (strpos(lower(a.filename),lower($2))>0 OR strpos(lower(f.name),lower($2))>0 OR
      (f.classification<>'restricted' AND a.search_document @@ plainto_tsquery('simple',$2)))
  UNION ALL
  SELECT 5,m.id,jsonb_build_object('kind','meeting','id',m.id,'title',m.title,
    'project_id',m.project_id,'starts_at',m.starts_at,'excerpt',m.excerpt)
  FROM search_meetings($1,$2,CASE WHEN $5::int=5 THEN $6::uuid END) m WHERE 5=ANY($4::int[])
  UNION ALL
  SELECT 6,m.id,jsonb_build_object('kind','message','id',m.id,'title',m.excerpt,
    'thread_id',m.thread_id,'sequence',m.seq,'thread_title',m.thread_title,
    'project_id',m.project_id,'sent_at',m.sent_at,'author',m.author)
  FROM search_chat_messages($1,$2,CASE WHEN $5::int=6 THEN $6::uuid END) m WHERE 6=ANY($4::int[])
  UNION ALL
  SELECT 7,e.id,jsonb_build_object('kind','event','id',e.id,'title',e.title,'project_id',e.project_id,
    'event_day',e.event_day,'last_day',e.last_day,'starts_at',e.starts_at,'excerpt',search_excerpt(e.description,$2))
  FROM calendar_entries e WHERE e.workspace_id=$1 AND 7=ANY($4::int[]) AND NOT e.cancelled AND
    -- A meeting is also an event. It appears once, among the meetings.
    (e.meeting_id IS NULL OR NOT $7::boolean) AND
    (strpos(lower(e.title),lower($2))>0 OR strpos(lower(e.description),lower($2))>0)
)`;
interface Match {
  rank: number;
  id: string;
  item: object;
}
function toPage(rows: Match[]) {
  const items = rows.slice(0, pageSize);
  const last = items.at(-1);
  return {
    items: items.map(({ item }) => item),
    next: rows.length > pageSize && last ? `${last.rank}:${last.id}` : null,
  };
}

/** Ranks of the types that the workspace has turned on. */
function enabledTypes(modules: Record<string, boolean>) {
  const enabled = [
    modules.projects,
    modules.tasks,
    modules.notes,
    modules.storage,
    meetingsConfigured && modules.meetings,
    modules.chat,
    modules.calendar,
    modules.warehouse,
  ];
  return enabled.flatMap((on, index) => (on ? [index + 1] : []));
}

/**
 * Articles come in the order of the warehouse, which forgives mistakes. Unlike
 * the warehouse, a general search lists none when a word matches no article.
 */
async function findArticles(
  db: PoolClient,
  workspace: string,
  query: string,
  previous: string | null,
) {
  const snapshot = await readSnapshot({ db, workspace });
  const found = searchArticles(snapshot.index, snapshot.numbers, query);
  const hits = found.dropped.length ? [] : found.hits;
  const start = previous ? hits.findIndex(({ id }) => id === previous) + 1 : 0;
  const position = new Map(snapshot.articles.map(({ id }, at) => [id, at]));
  return toPage(
    hits.slice(start, start + pageSize + 1).map(({ id }) => {
      const { name, ...article } = summary(snapshot, position.get(id)!);
      return {
        rank: articles,
        id,
        item: { kind: "article", title: name, ...article },
      };
    }),
  );
}

@Controller("workspaces/:workspace/search")
export class SearchController {
  @Get() search(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("q") input: unknown = "",
    @Query("type") resultType: unknown = "all",
    @Query("after") after?: unknown,
  ) {
    const query = readQuery(input);
    if (typeof resultType !== "string") throw new BadRequestException();
    const type = types.indexOf(resultType);
    if (type < 0) throw new BadRequestException();
    const [previousType, previousId] = readCursor(after, type);

    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user, modules) => {
        const enabled = enabledTypes(modules);
        if (type === articles)
          return enabled.includes(articles)
            ? findArticles(db, workspace, query, previousId)
            : { items: [], next: null };
        const { rows } = await db.query<Match>(
          `${matches}
           SELECT rank,id,item FROM matches
           WHERE $6::uuid IS NULL OR (rank,id)>($5::int,$6::uuid)
           ORDER BY rank,id LIMIT $8`,
          [
            workspace,
            query,
            user,
            // Clients of "all" predate events and articles, which must be asked for.
            enabled.filter((rank) => (type ? rank === type : rank < events)),
            previousType,
            previousId,
            enabled.includes(types.indexOf("meetings")),
            pageSize + 1,
          ],
        );
        return toPage(rows);
      },
    );
  }

  /** The first page of every enabled type, read in one snapshot. */
  @Get("groups") groups(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("q") input: unknown,
  ) {
    const query = readQuery(input);
    if (!query) throw new BadRequestException();
    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user, modules) => {
        const enabled = enabledTypes(modules);
        const { rows } = await db.query<Match>(
          `${matches}, ranked AS (
             SELECT rank,id,item,row_number() OVER (PARTITION BY rank ORDER BY id) AS position FROM matches
           )
           SELECT rank,id,item FROM ranked WHERE position<=$8 ORDER BY rank,id`,
          [
            workspace,
            query,
            user,
            enabled,
            0,
            null,
            enabled.includes(types.indexOf("meetings")),
            pageSize + 1,
          ],
        );
        return {
          groups: await Promise.all(
            enabled.map(async (rank) => ({
              type: types[rank],
              ...(rank === articles
                ? await findArticles(db, workspace, query, null)
                : toPage(rows.filter((row) => row.rank === rank))),
            })),
          ),
        };
      },
    );
  }
}
