import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { createHash, randomUUID } from "node:crypto";
import { attachmentContentType } from "./attachment-format.js";
import {
  FolderFilesController,
  libraryFilename,
  libraryObject,
  readFileObject,
} from "./attachments.js";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { readSelection, selection, uniquePaths } from "./file-selection.js";
import { session } from "./identity.js";
import { readZip, writeZip, zipContent } from "./zip-archive.js";

export const archiveLimit = 25 * 1048576;
const unpackedFiles = 200;
const fileLimit = 10 * 1048576;
const files = new FolderFilesController();

/** What the service keeps about new bytes: their type and their digest. */
export const newFile = (filename: string, bytes: Buffer) => ({
  bytes,
  contentType: attachmentContentType(filename, bytes, true),
  digest: createHash("sha256").update(bytes).digest("hex"),
});

export function archiveName(value: unknown) {
  if (
    typeof value !== "string" ||
    !libraryFilename.test(value) ||
    !/\.zip$/i.test(value)
  )
    throw new BadRequestException("Invalid archive name");
  return value;
}

export function pack(chosen: Parameters<typeof writeZip>[0]) {
  const bytes = writeZip(chosen);
  if (bytes.length > archiveLimit)
    throw new HttpException("The archive is too large", 413);
  return bytes;
}

/** The entries of an archive that are files, without the notes of a Mac. */
const contents = (bytes: Buffer) =>
  (readZip(bytes) ?? []).filter(
    ({ name }) =>
      !name.endsWith("/") &&
      !/(^|\/)(__MACOSX\/|\.DS_Store$|\._)/.test(name) &&
      !name.includes("\0"),
  );

@Controller("workspaces/:workspace/storage")
export class ArchivesController {
  /** Packs files, folders and notes into an archive in a folder. */
  @Post("archives") async create(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body()
    body: { id?: unknown; folder_id?: unknown; filename?: unknown } | null,
  ) {
    const { id, folder_id: folder } = body ?? {};
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      typeof folder !== "string" ||
      !uuid.test(folder)
    )
      throw new BadRequestException();
    const filename = archiveName(body?.filename);
    const chosen = selection(body);
    const token = session(req);
    const bytes = await inWorkspace(
      token,
      w,
      "storage",
      async (db, _user, modules) => {
        const {
          rows: [target],
        } = await db.query<{ classification: string }>(
          "SELECT classification FROM storage_folders WHERE workspace_id=$1 AND id=$2 AND can_access_folder($1,$2,true)",
          [w, folder],
        );
        if (!target) throw new NotFoundException();
        const found = await readSelection(db, w, chosen, modules);
        if (
          found.classification === "restricted" &&
          target.classification !== "restricted"
        )
          throw new ForbiddenException(
            "Restricted files stay in restricted folders",
          );
        return pack(found.files);
      },
    );
    return files.store(
      token,
      w,
      folder,
      id,
      filename,
      newFile(filename, bytes),
    );
  }

  @Get("folders/:folder/files/:id/contents") async list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("folder", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const { bytes } = await this.read(session(req), w, folder, id);
    return {
      items: contents(bytes)
        .map(({ name, size }) => ({ name, size }))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })),
    };
  }

  /**
   * Unpacks an archive into a new folder beside it. Each file passes the same
   * checks as an upload. The answer names the files that were left out.
   */
  @Post("folders/:folder/files/:id/unpack") async unpack(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("folder", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const token = session(req);
    const archive = await this.read(token, w, folder, id);
    const entries = contents(archive.bytes);
    if (!entries.length || entries.length > unpackedFiles)
      throw new BadRequestException("Too many files, or none");
    const left: string[] = [];
    const ready: { path: string[]; file: ReturnType<typeof newFile> }[] = [];
    const free = uniquePaths();
    for (const entry of entries) {
      const parts = entry.name
        .split("/")
        .map((part) =>
          part
            .replace(/[^\p{L}\p{N} _().,&'+-]+/gu, " ")
            .trim()
            .slice(-110),
        )
        .filter(Boolean);
      const name = parts.at(-1) ?? "";
      const bytes =
        entry.size <= fileLimit &&
        libraryFilename.test(name) &&
        parts.length < 9
          ? zipContent(archive.bytes, entry)
          : null;
      try {
        if (!bytes?.length) throw new BadRequestException();
        ready.push({
          path: free(parts.join("/")).split("/"),
          file: newFile(name, bytes),
        });
      } catch {
        left.push(entry.name);
      }
    }
    if (!ready.length)
      throw new BadRequestException("Nothing in the archive can be kept");
    const { root, folders } = await inWorkspace(
      token,
      w,
      "storage",
      async (db, user) => {
        const {
          rows: [around],
        } = await db.query(
          `SELECT id,desk,scope,project_id,access_mode,classification FROM storage_folders
           WHERE workspace_id=$1 AND id=$2 AND can_access_folder($1,$2,true)`,
          [w, folder],
        );
        if (!around) throw new NotFoundException();
        // All of it fits, or none of it is unpacked.
        const { rowCount: fits } = await db.query(
          "SELECT 1 WHERE attachment_capacity($1,$2)",
          [w, ready.reduce((sum, { file }) => sum + file.bytes.length, 0)],
        );
        if (!fits) throw new HttpException("Workspace quota reached", 413);
        const folders = new Map<string, string>();
        const add = async (
          path: string,
          name: string,
          parent: string | null,
        ) => {
          const made = randomUUID();
          await db.query(
            `INSERT INTO storage_folders(workspace_id,id,owner_id,name,scope,project_id,access_mode,revision,classification,parent_id)
             VALUES($1,$2,$3,$4,$5,$6,$7,1,$8,$9)`,
            [
              w,
              made,
              user,
              name.slice(0, 100),
              around.scope,
              around.project_id,
              around.access_mode,
              around.classification,
              parent,
            ],
          );
          // The history only accepts a folder that is already there.
          await db.query(
            `INSERT INTO storage_folder_events(workspace_id,folder_id,revision,actor_id,scope,access_mode,project_id)
             VALUES($1,$2,1,$3,$4,$5,$6)`,
            [
              w,
              made,
              user,
              around.scope,
              around.access_mode,
              around.project_id,
            ],
          );
          folders.set(path, made);
          return made;
        };
        const root = await add(
          "",
          archive.name.replace(/\.zip$/i, ""),
          around.desk ? null : around.id,
        );
        for (const { path } of ready)
          for (let depth = 1; depth < path.length; depth++) {
            const at = path.slice(0, depth).join("/");
            if (!folders.has(at))
              await add(
                at,
                path[depth - 1],
                folders.get(path.slice(0, depth - 1).join("/"))!,
              );
          }
        return { root, folders };
      },
      { changeAccess: true },
    );
    for (const { path, file } of ready)
      await files.store(
        token,
        w,
        folders.get(path.slice(0, -1).join("/"))!,
        randomUUID(),
        path.at(-1)!,
        file,
      );
    return { folder_id: root, count: ready.length, left };
  }

  private read(token: string, w: string, folder: string, id: string) {
    return inWorkspace(token, w, "storage", async (db) => {
      const {
        rows: [row],
      } = await db.query<{
        filename: string;
        digest: string;
        object_id: string;
        stored_under: string | null;
      }>(
        `SELECT filename,digest,object_id,stored_under FROM note_attachments
         WHERE workspace_id=$1 AND folder_id=$2 AND id=$3 AND ready AND trashed_at IS NULL AND filename ~* '\\.zip$'`,
        [w, folder, id],
      );
      if (!row) throw new NotFoundException();
      return readFileObject(
        libraryObject(w, row.stored_under ?? folder, row.object_id),
        row,
      );
    });
  }
}
