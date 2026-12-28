import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { randomUUID } from "node:crypto";
import { archiveName, newFile, pack } from "./archives.js";
import { libraryObject, storeFileObject } from "./attachments.js";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { readSelection, selection } from "./file-selection.js";
import { session } from "./identity.js";
import { fileText } from "./library-search-text.js";

const looseFiles = 50;

function transferError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "42501") throw new ForbiddenException();
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT409") throw new ConflictException();
    if (error.code === "PT413")
      throw new HttpException("Workspace quota reached", 413);
  }
  throw error;
}

/**
 * Files that people of a workspace send to each other. The recipient gets
 * copies, and only after accepting them.
 */
@Controller("workspaces/:workspace/storage/transfers")
export class TransfersController {
  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db) => ({
      items: (
        await db.query("SELECT read_file_transfers($1) AS item", [w])
      ).rows.map(({ item }) => item),
    }));
  }

  @Get("recipients") recipients(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Query("q") query: unknown = "",
  ) {
    if (typeof query !== "string" || query.length > 100 || query.includes("\0"))
      throw new BadRequestException();
    return inWorkspace(session(req), w, "storage", async (db) => ({
      items: (
        await db.query("SELECT transfer_recipients($1,$2) AS person", [
          w,
          query.trim(),
        ])
      ).rows.map(({ person }) => person),
    }));
  }

  /** Files go one by one, unless the request names an archive for them. */
  @Post() async send(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Body()
    body: {
      id?: unknown;
      recipient_id?: unknown;
      message?: unknown;
      archive?: unknown;
      folders?: unknown;
    } | null,
  ) {
    const { id, recipient_id: recipient, message = "" } = body ?? {};
    if (
      typeof id !== "string" ||
      !uuid.test(id) ||
      typeof recipient !== "string" ||
      !uuid.test(recipient) ||
      typeof message !== "string" ||
      message.length > 500 ||
      message.includes("\0")
    )
      throw new BadRequestException();
    const chosen = selection(body);
    const archive =
      body?.archive === undefined ? null : archiveName(body.archive);
    if (chosen.folders.length && !archive)
      throw new BadRequestException("Folders travel in an archive");
    const token = session(req);
    const prepared = await inWorkspace(
      token,
      w,
      "storage",
      async (db, _user, modules) => {
        const found = await readSelection(db, w, chosen, modules);
        if (found.classification === "restricted")
          throw new ForbiddenException("Restricted files cannot be sent");
        if (!archive && found.files.length > looseFiles)
          throw new HttpException("Too many files at once", 413);
        const files = (
          archive ? [{ path: archive, bytes: pack(found.files) }] : found.files
        ).map(({ path, bytes }) => ({
          id: randomUUID(),
          object: randomUUID(),
          name: path,
          ...newFile(path, bytes),
        }));
        const {
          rows: [{ folder }],
        } = await db
          .query<{ folder: string | null }>(
            "SELECT prepare_file_transfer($1,$2,$3,$4,$5,$6) AS folder",
            [
              w,
              id,
              recipient,
              message.trim(),
              JSON.stringify(
                files.map(({ bytes, contentType: _type, ...file }) => ({
                  ...file,
                  size: bytes.length,
                })),
              ),
              found.classification,
            ],
          )
          .catch(transferError);
        return { folder, files };
      },
    );
    const { folder, files } = prepared;
    // A repeated request was sent already.
    if (!folder) return { id };
    const words: Record<string, string> = {};
    for (const file of files) {
      await storeFileObject(
        libraryObject(w, folder, file.object),
        file.bytes,
        file.contentType,
      );
      const text = await fileText(file.name, file.bytes);
      if (text) words[file.id] = text.replaceAll("\0", "");
    }
    await inWorkspace(token, w, "storage", (db) =>
      db
        .query("SELECT send_file_transfer($1,$2,$3)", [
          w,
          id,
          JSON.stringify(words),
        ])
        .catch(transferError),
    );
    return { id };
  }

  /** The name is for the folder that holds several files. */
  @Post(":id/accept")
  @HttpCode(200)
  accept(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { name?: unknown } | null,
  ) {
    const name = body?.name;
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.trim().length > 100 ||
      name.includes("\0")
    )
      throw new BadRequestException();
    return inWorkspace(session(req), w, "storage", async (db) => {
      const { rows } = await db
        .query<{ folder_id: string }>(
          "SELECT accept_file_transfer($1,$2,$3) AS folder_id",
          [w, id, name.trim()],
        )
        .catch(transferError);
      return rows[0];
    });
  }

  /** Declines a transfer that came in, or takes back one that went out. */
  @Post(":id/stop")
  @HttpCode(204)
  async stop(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    await inWorkspace(session(req), w, "storage", (db) =>
      db
        .query("SELECT stop_file_transfer($1,$2)", [w, id])
        .catch(transferError),
    );
  }
}
