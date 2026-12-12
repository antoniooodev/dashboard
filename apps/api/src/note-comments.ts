import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { field, reserveCreation, uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

async function requireActivePage(
  db: PoolClient,
  workspace: string,
  page: string,
) {
  const { rowCount } = await db.query(
    "SELECT 1 FROM visible_note_pages WHERE workspace_id=$1 AND id=$2 AND NOT archived",
    [workspace, page],
  );
  if (!rowCount) throw new NotFoundException();
}

@Controller("workspaces/:workspace/notes/:page/comments")
export class NoteCommentsController {
  @Get("mention-options") mentionOptions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Query("q") query: unknown,
  ) {
    if (
      typeof query !== "string" ||
      !query.trim() ||
      query.length > 100 ||
      /[\p{Cc}\p{Surrogate}]/u.test(query)
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "notes", async (db) => {
      await requireActivePage(db, workspace, page);
      const { rows } = await db.query(
        "SELECT * FROM search_note_comment_mentions($1,$2,$3)",
        [workspace, page, query],
      );
      return { items: rows };
    });
  }

  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Query("before", new ParseUUIDPipe({ optional: true })) before?: string,
  ) {
    return inWorkspace(session(req), workspace, "notes", async (db) => {
      await requireActivePage(db, workspace, page);
      const { rows } = await db.query(
        `SELECT c.id,c.body,i.name AS author,c.created_at
         FROM note_comments c JOIN identities i ON i.id=c.author_id
         WHERE c.workspace_id=$1 AND c.page_id=$2 AND ($3::uuid IS NULL OR (c.created_at,c.id)<(
           SELECT created_at,id FROM note_comments WHERE workspace_id=$1 AND page_id=$2 AND id=$3
         )) ORDER BY c.created_at DESC,c.id DESC LIMIT 21`,
        [workspace, page, before ?? null],
      );
      return { items: rows.slice(0, 20), next: rows[20] ? rows[19].id : null };
    });
  }

  @Post() post(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Body() body: unknown,
  ) {
    const comment = field(body, "body", 4000);
    const key = req.get("idempotency-key");
    const mentions: unknown =
      body && typeof body === "object"
        ? Reflect.get(body, "mentions")
        : undefined;
    if (
      !key ||
      comment.includes("\0") ||
      /\p{Surrogate}/u.test(comment) ||
      (mentions !== undefined &&
        (!Array.isArray(mentions) ||
          mentions.length > 10 ||
          !mentions.every((id) => typeof id === "string" && uuid.test(id))))
    )
      throw new BadRequestException();
    const recipients: string[] = (mentions ?? [])
      .map((id: string) => id.toLowerCase())
      .sort();
    if (new Set(recipients).size !== recipients.length)
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "notes", async (db, user) => {
      await requireActivePage(db, workspace, page);
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "note_comment",
        key,
        [page.toLowerCase(), comment, ...recipients],
      );
      if (!replay) {
        await db.query(
          "INSERT INTO note_comments(workspace_id,page_id,id,author_id,body) VALUES($1,$2,$3,$4,$5)",
          [workspace, page, id, user, comment],
        );
        if (recipients.length) {
          const {
            rows: [{ issued }],
          } = await db.query<{ issued: boolean }>(
            "SELECT issue_note_comment_mentions($1,$2,$3,$4) AS issued",
            [workspace, page, id, recipients],
          );
          if (!issued)
            throw new UnprocessableEntityException(
              "A mentioned member cannot read this page",
            );
        }
      }
      return { id };
    });
  }
}
