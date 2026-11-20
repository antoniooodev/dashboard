import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { field, reserveCreation, uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { noteMarkdown, parseNoteDocument } from "./note-document.js";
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
function values(body: Draft) {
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

@Controller("workspaces/:workspace/notes")
export class NotesController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("q") query?: string,
  ) {
    if (
      query !== undefined &&
      (typeof query !== "string" ||
        query.length > 160 ||
        query.includes("\u0000"))
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "notes",
      async (db) =>
        (
          await db.query(
            `SELECT ${columns},owned FROM visible_note_pages WHERE workspace_id=$1 AND ($2::text IS NULL OR
              (NOT archived AND (strpos(lower(title),lower($2))>0 OR strpos(lower(content),lower($2))>0 OR EXISTS(SELECT FROM unnest(tags) tag WHERE strpos(lower(tag),lower($2))>0)))) ORDER BY updated_at DESC,id`,
            [w, query ?? null],
          )
        ).rows,
    );
  }
  @Post() create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body() body: Draft,
  ) {
    const { title, content, tags, blocks } = values(body);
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
        `SELECT ${columns},content,blocks,owned FROM visible_note_pages WHERE workspace_id=$1 AND id=$2`,
        [w, id],
      );
      if (!rows.length) throw new NotFoundException();
      return rows[0];
    });
  }
  @Get(":id/export") exportMarkdown(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "notes", async (db) => {
      const {
        rows: [note],
      } = await db.query(
        "SELECT title,content,blocks FROM visible_note_pages WHERE workspace_id=$1 AND id=$2",
        [w, id],
      );
      if (!note) throw new NotFoundException();
      return {
        filename: note.title.replace(/[^\p{L}\p{N} _-]/gu, "_") + ".md",
        markdown:
          "# " +
          note.title +
          "\n\n" +
          (note.blocks ? noteMarkdown(note.blocks) : note.content) +
          "\n",
      };
    });
  }
  @Put(":id") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: Draft,
  ) {
    const { title, content, tags, blocks } = values(body);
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
  @Get(":id/versions/:version") version(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("version") version: string,
  ) {
    if (!/^[1-9]\d{0,9}$/.test(version) || Number(version) > 2147483647)
      throw new BadRequestException();
    return inWorkspace(session(req), w, "notes", async (db) => {
      const { rows } = await db.query(
        "SELECT version,title,content,tags,blocks FROM note_revisions WHERE workspace_id=$1 AND page_id=$2 AND version=$3",
        [w, id, version],
      );
      if (!rows.length) throw new NotFoundException();
      return rows[0];
    });
  }
}
