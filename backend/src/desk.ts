import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import { libraryFilename } from "./attachments.js";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

const itemLimit = 2000;
const cells = 400;

/** Turns the refusals of the folder functions into answers of the API. */
export function folderError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT422")
      throw new UnprocessableEntityException("The folder does not fit there");
  }
  throw error;
}

function deskPositions(value: unknown) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new BadRequestException();
  const entries = Object.entries(value);
  if (
    entries.length > itemLimit ||
    entries.some(
      ([id, cell]) =>
        !uuid.test(id) ||
        !Array.isArray(cell) ||
        cell.length !== 2 ||
        cell.some(
          (part) => !Number.isInteger(part) || part < 0 || part >= cells,
        ),
    )
  )
    throw new BadRequestException();
  return JSON.stringify(Object.fromEntries(entries));
}

/**
 * Everything that a person can open in Documents, with the folder it lies in.
 * Row policies decide what is readable, as in the Notes and Storage operations.
 */
@Controller("workspaces/:workspace")
export class DeskController {
  @Get("desk") read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(
      session(req),
      w,
      "overview",
      async (db, user, modules) => {
        if (!modules.notes && !modules.storage) throw new ForbiddenException();
        const folders = modules.storage
          ? (
              await db.query(
                `SELECT f.id,f.name,f.parent_id,f.desk,f.scope,f.project_id,f.access_mode,f.revision,f.classification,
                   f.owner_id=$2 AS owned,f.owner_id=$2 OR f.access_mode='edit' AS writable,i.name AS owner
                 FROM storage_folders f JOIN identities i ON i.id=f.owner_id
                 WHERE f.workspace_id=$1 AND (NOT f.desk OR f.owner_id=$2) ORDER BY lower(f.name),f.id`,
                [w, user],
              )
            ).rows
          : [];
        const files = modules.storage
          ? (
              await db.query(
                `SELECT a.id,a.filename,a.folder_id,a.size_bytes,a.file_revision,coalesce(a.replaced_at,a.reserved_at) AS at
                 FROM note_attachments a JOIN storage_folders f ON (f.workspace_id,f.id)=(a.workspace_id,a.folder_id)
                 WHERE a.workspace_id=$1 AND a.ready AND a.trashed_at IS NULL
                 ORDER BY at DESC,a.id LIMIT $2`,
                [w, itemLimit],
              )
            ).rows
          : [];
        const notes = modules.notes
          ? (
              await db.query(
                `SELECT n.id,n.title,n.updated_at AS at,n.favorite,n.owned AS own,p.project_id,
                   CASE WHEN n.owned THEN coalesce(s.scope,'private') END AS scope,
                   left(regexp_replace(n.content,'\\s+',' ','g'),160) AS excerpt,f.id AS folder_id
                 FROM visible_note_pages n
                 LEFT JOIN visible_project_notes p ON (p.workspace_id,p.id)=(n.workspace_id,n.id)
                 LEFT JOIN note_sharing s ON (s.workspace_id,s.page_id)=(n.workspace_id,n.id)
                 LEFT JOIN note_folders l ON (l.workspace_id,l.page_id)=(n.workspace_id,n.id) AND $2::boolean
                 LEFT JOIN storage_folders f ON (f.workspace_id,f.id)=(l.workspace_id,l.folder_id)
                 WHERE n.workspace_id=$1 AND NOT n.archived ORDER BY n.updated_at DESC,n.id LIMIT $3`,
                [w, modules.storage, itemLimit],
              )
            ).rows
          : [];
        const { rows: places } = await db.query<{
          place: string;
          positions: Record<string, [number, number]>;
        }>(
          "SELECT place,positions FROM desk_positions WHERE workspace_id=$1 AND user_id=$2",
          [w, user],
        );
        const {
          rows: [capabilities],
        } = await db.query(
          `SELECT EXISTS(SELECT FROM workspace_storage_managers WHERE workspace_id=$1 AND user_id=$2) AS "canViewUsage",
             can_manage_storage_quota($1) AS "canManageQuota"`,
          [w, user],
        );
        return {
          folders,
          files,
          notes,
          positions: Object.fromEntries(
            places.map(({ place, positions }) => [place, positions]),
          ),
          partial: files.length === itemLimit || notes.length === itemLimit,
          ...capabilities,
        };
      },
    );
  }

  @Put("desk/positions/:place")
  @HttpCode(204)
  async arrange(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("place", ParseUUIDPipe) place: string,
    @Body() body: { positions?: unknown } | null,
  ) {
    const positions = deskPositions(body?.positions);
    await inWorkspace(session(req), w, "overview", async (db, user) => {
      await db.query(
        `INSERT INTO desk_positions(workspace_id,user_id,place,positions) VALUES($1,$2,$3,$4)
         ON CONFLICT(workspace_id,user_id,place) DO UPDATE SET positions=excluded.positions`,
        [w, user, place, positions],
      );
    });
  }

  @Put("desk/notes/:id")
  @HttpCode(204)
  async placeNote(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { folder_id?: unknown } | null,
  ) {
    const folder = body?.folder_id;
    if (folder !== null && (typeof folder !== "string" || !uuid.test(folder)))
      throw new BadRequestException();
    await inWorkspace(
      session(req),
      w,
      "notes",
      async (db, _user, { storage }) => {
        if (
          !(
            await db.query(
              "SELECT 1 FROM note_pages WHERE workspace_id=$1 AND id=$2 AND NOT archived FOR UPDATE",
              [w, id],
            )
          ).rowCount
        )
          throw new NotFoundException();
        if (folder === null) {
          await db.query(
            "DELETE FROM note_folders WHERE workspace_id=$1 AND page_id=$2",
            [w, id],
          );
          return;
        }
        if (
          !storage ||
          !(
            await db.query(
              "SELECT 1 FROM storage_folders WHERE workspace_id=$1 AND id=$2 AND NOT desk AND can_access_folder($1,$2,true)",
              [w, folder],
            )
          ).rowCount
        )
          throw new NotFoundException();
        await db.query(
          `INSERT INTO note_folders(workspace_id,page_id,folder_id) VALUES($1,$2,$3)
           ON CONFLICT(workspace_id,page_id) DO UPDATE SET folder_id=excluded.folder_id`,
          [w, id, folder],
        );
      },
    );
  }

  /** Moves a file, gives it another name, or both. Its earlier versions follow. */
  @Patch("storage/folders/:folder/files/:id/place") placeFile(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("folder", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { folder_id?: unknown; filename?: unknown } | null,
  ) {
    const target = body?.folder_id ?? folder;
    const filename = body?.filename;
    if (
      typeof target !== "string" ||
      !uuid.test(target) ||
      (filename !== undefined &&
        (typeof filename !== "string" || !libraryFilename.test(filename)))
    )
      throw new BadRequestException();
    return inWorkspace(session(req), w, "storage", async (db, user) => {
      const {
        rows: [allowed],
      } = await db.query<{ both: boolean; kept: boolean }>(
        `SELECT can_access_folder($1,$2,true) AND can_access_folder($1,$3,true) AS both,
           EXISTS(SELECT FROM storage_folders f JOIN storage_folders t ON t.workspace_id=f.workspace_id AND t.id=$3
             WHERE f.workspace_id=$1 AND f.id=$2 AND f.classification='restricted'
               AND t.classification<>'restricted' AND f.owner_id<>$4) AS kept`,
        [w, folder, target, user],
      );
      if (!allowed.both) throw new NotFoundException();
      // Only the person who classifies the folder takes files out of it.
      if (allowed.kept) throw new ForbiddenException();
      const {
        rows: [file],
      } = await db.query<{ filename: string }>(
        `SELECT filename FROM note_attachments
         WHERE workspace_id=$1 AND folder_id=$2 AND id=$3 AND ready AND trashed_at IS NULL FOR UPDATE`,
        [w, folder, id],
      );
      if (!file) throw new NotFoundException();
      const type = (name: string) => name.split(".").at(-1)!.toLowerCase();
      if (filename !== undefined && type(filename) !== type(file.filename))
        throw new BadRequestException("The type of a file cannot change");
      const pending = await db.query(
        "SELECT 1 FROM note_attachments WHERE workspace_id=$1 AND replacement_for=$2",
        [w, id],
      );
      if (pending.rowCount)
        throw new ConflictException("A new version is being saved");
      await db.query(
        `UPDATE note_attachments a SET filename=coalesce($5,filename),folder_id=$4,
           stored_under=CASE WHEN a.folder_id=$4 THEN a.stored_under ELSE coalesce(a.stored_under,a.folder_id) END,
           search_document=CASE WHEN f.classification='restricted' THEN NULL ELSE a.search_document END
         FROM storage_folders f WHERE (f.workspace_id,f.id)=($1,$4)
           AND a.workspace_id=$1 AND a.folder_id=$2 AND (a.id=$3 OR a.version_of=$3)`,
        [w, folder, id, target, filename ?? null],
      );
      return {
        id,
        folder_id: target.toLowerCase(),
        filename: filename ?? file.filename,
      };
    });
  }

  @Get("storage/folder-trash") trash(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(
      session(req),
      w,
      "storage",
      async (db) =>
        (await db.query("SELECT * FROM trashed_storage_folders($1)", [w])).rows,
    );
  }

  @Delete("storage/folders/:id") remove(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db) => {
      await db
        .query("SELECT trash_storage_folder($1,$2)", [w, id])
        .catch(folderError);
      return { id };
    });
  }

  @Post("storage/folders/:id/restore")
  @HttpCode(200)
  restore(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db) => {
      await db
        .query("SELECT restore_storage_folder($1,$2)", [w, id])
        .catch(folderError);
      return { id };
    });
  }
}
