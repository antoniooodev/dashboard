import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  NotFoundException,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { field, reserveCreation, uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import {
  blocksFromMarkdown,
  noteHtml,
  noteMarkdown,
  parseNoteDocument,
} from "./note-document.js";
import { session } from "./identity.js";

interface Draft {
  title?: unknown;
  content?: unknown;
  blocks?: unknown;
  tags?: unknown;
  favorite?: unknown;
  parent_id?: unknown;
  archived?: unknown;
  version?: unknown;
}
export function noteDraftValues(body: Draft) {
  const title = field(body, "title", 160);
  if (
    (body.content === undefined
      ? body.blocks == null
      : typeof body.content !== "string" ||
        body.content.length > 50000 ||
        body.content.includes("\u0000")) ||
    title.includes("\u0000")
  )
    throw new BadRequestException();
  let content = typeof body.content === "string" ? body.content : "";
  let blocks: string | null | undefined =
    body.blocks === null ? null : undefined;
  if (body.blocks != null) {
    try {
      const doc = parseNoteDocument(body.blocks);
      content = doc.textBetween(0, doc.content.size, "\n", "\n");
      blocks = JSON.stringify(doc.toJSON());
    } catch {
      throw new BadRequestException("Invalid note document");
    }
  }
  const tags = body.tags;
  if (
    tags !== undefined &&
    (!Array.isArray(tags) ||
      tags.length > 12 ||
      tags.some(
        (t) =>
          typeof t !== "string" ||
          !t.trim() ||
          t.trim().length > 40 ||
          t.includes(",") ||
          t.includes("\u0000"),
      ))
  )
    throw new BadRequestException();
  if (body.favorite !== undefined && typeof body.favorite !== "boolean")
    throw new BadRequestException();
  return {
    title,
    content,
    blocks,
    tags:
      tags === undefined
        ? undefined
        : [...new Set<string>(tags.map((t) => t.trim()))],
  };
}
const columns = "id,parent_id,title,archived,version,updated_at,tags,favorite";
const historyPageSize = 20;

function parseRevisionNumber(value: unknown) {
  if (
    typeof value !== "string" ||
    !/^[1-9]\d{0,9}$/.test(value) ||
    Number(value) > 2147483647
  )
    throw new BadRequestException();
  return Number(value);
}

/** A note as a Markdown file, under its title. */
export const noteFile = (note: {
  title: string;
  content: string;
  blocks: Parameters<typeof noteMarkdown>[0] | null;
}) =>
  "# " +
  note.title +
  "\n\n" +
  (note.blocks ? noteMarkdown(note.blocks) : note.content) +
  "\n";

@Controller("workspaces/:workspace/notes")
export class NotesController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("q") query?: string,
    @Query("archived") archive?: string,
  ) {
    if (
      query !== undefined &&
      (typeof query !== "string" ||
        query.length > 160 ||
        query.includes("\u0000"))
    )
      throw new BadRequestException();
    if (archive !== undefined && archive !== "true" && archive !== "false")
      throw new BadRequestException();
    const archived =
      archive === undefined && query === undefined ? null : archive === "true";
    return inWorkspace(
      session(req),
      w,
      "notes",
      async (db) =>
        (
          await db.query(
            `SELECT ${columns},owned FROM visible_note_pages
              WHERE workspace_id=$1 AND ($3::boolean IS NULL OR archived=$3)
                AND ($2::text IS NULL OR strpos(lower(title),lower($2))>0
                  OR strpos(lower(content),lower($2))>0
                  OR EXISTS(SELECT FROM unnest(tags) tag WHERE strpos(lower(tag),lower($2))>0))
              ORDER BY updated_at DESC,id`,
            [w, query ?? null, archived],
          )
        ).rows,
    );
  }
  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body() body: Draft,
  ) {
    const { title, content, tags, blocks } = noteDraftValues(body);
    if (
      body.favorite !== undefined ||
      body.archived !== undefined ||
      body.version !== undefined
    )
      throw new BadRequestException();
    const parent = body.parent_id ?? null;
    if (parent !== null && (typeof parent !== "string" || !uuid.test(parent)))
      throw new BadRequestException();
    return inWorkspace(session(req), w, "notes", async (db, user) => {
      const { id, replay } = await reserveCreation(
        db,
        w,
        user,
        "note",
        req.get("idempotency-key"),
        [
          title,
          content,
          parent ?? "",
          ...(tags ?? []),
          ...(blocks ? ["blocks", blocks] : []),
        ],
      );
      if (!replay) {
        if (
          parent &&
          !(
            await db.query(
              "SELECT id FROM note_pages WHERE workspace_id=$1 AND id=$2 AND NOT archived FOR SHARE",
              [w, parent],
            )
          ).rowCount
        )
          throw new NotFoundException();
        await db.query(
          "INSERT INTO note_pages(workspace_id,id,owner_id,parent_id,title,content,tags,blocks) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [w, id, user, parent, title, content, tags ?? [], blocks],
        );
      }
      const { rows } = await db.query(
        `SELECT ${columns},content,blocks,owned FROM visible_note_pages WHERE workspace_id=$1 AND id=$2`,
        [w, id],
      );
      if (!rows.length) throw new NotFoundException();
      return rows[0];
    });
  }
  @Get(":id") detail(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "notes", async (db) => {
      const { rows } = await db.query(
        `SELECT ${columns},content,blocks,owned,EXISTS(
           SELECT FROM collaborative_note_pages WHERE workspace_id=$1 AND id=$2
         ) AS can_collaborate FROM visible_note_pages WHERE workspace_id=$1 AND id=$2`,
        [w, id],
      );
      if (!rows.length) throw new NotFoundException();
      const { can_collaborate, ...page } = rows[0];
      return can_collaborate ? { ...page, can_collaborate } : page;
    });
  }
  @Get(":id/collaboration") collaboration(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("known", new ParseIntPipe({ optional: true })) known?: number,
  ) {
    if (known !== undefined && (known < 1 || known > 2147483647))
      throw new BadRequestException("Invalid note version");
    return inWorkspace(
      session(req),
      w,
      "notes",
      async (db) => {
        const {
          rows: [snapshot],
        } = await db.query(
          "SELECT version,blocks,content FROM collaborative_note_pages WHERE workspace_id=$1 AND id=$2",
          [w, id],
        );
        if (!snapshot) throw new NotFoundException();
        return snapshot.version === known
          ? { version: known, unchanged: true }
          : snapshot;
      },
      { recordActivity: false },
    );
  }

  @Put(":id/collaboration") saveCollaboration(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version?: unknown; blocks?: unknown } | null,
  ) {
    const version = body?.version;
    if (
      typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1 ||
      version >= 2147483647
    )
      throw new BadRequestException("Invalid note version");
    let doc;
    try {
      doc = parseNoteDocument(body?.blocks);
    } catch {
      throw new BadRequestException("Invalid note document");
    }
    return inWorkspace(session(req), w, "notes", async (db) => {
      try {
        const {
          rows: [result],
        } = await db.query<{ version: number }>(
          "SELECT save_note_collaboration($1,$2,$3,$4,$5) AS version",
          [
            w,
            id,
            version,
            JSON.stringify(doc.toJSON()),
            doc.textBetween(0, doc.content.size, "\n", "\n"),
          ],
        );
        return result;
      } catch (reason) {
        if (reason instanceof Error && "code" in reason) {
          if (reason.code === "PT404") throw new NotFoundException();
          if (reason.code === "PT409") throw new ConflictException();
        }
        throw reason;
      }
    });
  }
  @Post("import") importMarkdown(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body()
    body: { title?: unknown; markdown?: unknown; parent_id?: unknown } | null,
  ) {
    let blocks: unknown;
    try {
      blocks = blocksFromMarkdown(body?.markdown);
    } catch (error) {
      if (error instanceof RangeError)
        throw new BadRequestException("Invalid note Markdown file");
      throw error;
    }
    return this.create(req, w, {
      title: body?.title,
      parent_id: body?.parent_id,
      blocks,
    });
  }

  @Get(":id/export") exportNote(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("format") format: unknown,
  ) {
    if (format !== undefined && format !== "html" && format !== "markdown")
      throw new BadRequestException();
    return inWorkspace(session(req), w, "notes", async (db) => {
      const {
        rows: [note],
      } = await db.query(
        "SELECT title,content,blocks FROM visible_note_pages WHERE workspace_id=$1 AND id=$2",
        [w, id],
      );
      if (!note) throw new NotFoundException();
      const filename = note.title.replace(/[^\p{L}\p{N} _-]/gu, "_");
      if (format === "html")
        return {
          filename: filename + ".html",
          html: noteHtml(note.title, note.content, note.blocks),
        };
      return {
        filename: filename + ".md",
        markdown: noteFile(note),
      };
    });
  }
  @Put(":id") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: Draft,
  ) {
    const { title, content, tags, blocks } = noteDraftValues(body);
    if (
      !Number.isSafeInteger(body.version) ||
      Number(body.version) < 1 ||
      typeof body.archived !== "boolean" ||
      body.parent_id !== undefined
    )
      throw new BadRequestException();
    return inWorkspace(session(req), w, "notes", async (db) => {
      const {
        rows: [current],
      } = await db.query(
        `SELECT ${columns},content,blocks,blocks IS NOT DISTINCT FROM $3::jsonb AS same_blocks FROM note_pages WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
        [w, id, blocks],
      );
      if (!current) throw new NotFoundException();
      const { same_blocks, ...page } = current;
      page.owned = true;
      const sameContent =
        (blocks === undefined || same_blocks) &&
        current.title === title &&
        current.content === content &&
        (!tags || JSON.stringify(tags) === JSON.stringify(current.tags));
      const sameFavorite =
        body.favorite === undefined || body.favorite === current.favorite;
      if (sameContent && sameFavorite && current.archived === body.archived)
        return page;
      if (current.archived && !sameContent) throw new ConflictException();
      if (current.version !== body.version) throw new ConflictException();
      return (
        await db.query(
          `UPDATE note_pages SET title=$3,content=$4,archived=$5,tags=coalesce($6,tags),favorite=coalesce($7,favorite),blocks=CASE WHEN $9 AND content=$4 THEN blocks ELSE $8::jsonb END,version=version+1,updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2 RETURNING ${columns},content,blocks,true AS owned`,
          [
            w,
            id,
            title,
            content,
            body.archived,
            tags,
            body.favorite,
            blocks,
            blocks === undefined,
          ],
        )
      ).rows[0];
    });
  }
  @Put(":id/parent") move(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { parent_id?: unknown; version?: unknown } | null,
  ) {
    const parent = body?.parent_id;
    const version = body?.version;
    if (
      (parent !== null && (typeof parent !== "string" || !uuid.test(parent))) ||
      typeof version !== "number" ||
      !Number.isInteger(version) ||
      version < 1 ||
      version > 2147483647
    )
      throw new BadRequestException("Invalid page move");

    return inWorkspace(session(req), w, "notes", async (db) => {
      try {
        const { rows } = await db.query(
          `SELECT ${columns},content,blocks,true AS owned FROM move_note_page($1,$2,$3,$4)`,
          [w, id, parent, version],
        );
        return rows[0];
      } catch (error) {
        if (error instanceof Error && "code" in error) {
          if (error.code === "42501") throw new ForbiddenException();
          if (error.code === "PT400") throw new BadRequestException();
          if (error.code === "PT404") throw new NotFoundException();
          if (error.code === "PT409") throw new ConflictException();
        }
        throw error;
      }
    });
  }
  @Get(":id/versions") versions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "notes", async (db) => {
      const { rows } = await db.query(
        "SELECT version,title,updated_at FROM note_revisions WHERE workspace_id=$1 AND page_id=$2 ORDER BY version DESC",
        [w, id],
      );
      if (!rows.length) throw new NotFoundException();
      return rows;
    });
  }
  @Get(":id/history") history(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("before") before?: string,
  ) {
    const cursor = before === undefined ? null : parseRevisionNumber(before);
    return inWorkspace(session(req), w, "notes", async (db, user) => {
      const { rows } = await db.query(
        `SELECT version,title,updated_at FROM note_revisions
         WHERE workspace_id=$1 AND page_id=$2 AND owner_id=$3
           AND ($4::integer IS NULL OR version<$4)
         ORDER BY version DESC LIMIT $5`,
        [w, id, user, cursor, historyPageSize + 1],
      );
      if (
        !rows.length &&
        !(
          await db.query(
            "SELECT 1 FROM note_pages WHERE workspace_id=$1 AND id=$2 AND owner_id=$3",
            [w, id, user],
          )
        ).rowCount
      )
        throw new NotFoundException();
      return {
        items: rows.slice(0, historyPageSize),
        next:
          rows.length > historyPageSize
            ? rows[historyPageSize - 1].version
            : null,
      };
    });
  }
  @Get(":id/versions/:version") version(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("version") version: string,
  ) {
    const requestedVersion = parseRevisionNumber(version);
    return inWorkspace(session(req), w, "notes", async (db) => {
      const { rows } = await db.query(
        "SELECT version,title,content,tags,blocks FROM note_revisions WHERE workspace_id=$1 AND page_id=$2 AND version=$3",
        [w, id, requestedVersion],
      );
      if (!rows.length) throw new NotFoundException();
      return rows[0];
    });
  }
}
