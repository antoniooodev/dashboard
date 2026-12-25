import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
  Res,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import type { PoolClient } from "pg";
import { attachmentContentType } from "./attachment-format.js";
import { scanAttachment } from "./attachments.js";
import { currentUser, inWorkspace, transaction } from "./database.js";
import { session } from "./identity.js";

const cardColumns = `title,about,version,CASE WHEN photo IS NOT NULL THEN photo_revision END AS photo`;
const maximumPhotoBytes = 65536;

function text(value: unknown, limit: number) {
  if (typeof value !== "string" || /[\0\p{Surrogate}]/u.test(value))
    throw new BadRequestException();
  const trimmed = value.trim();
  if ([...trimmed].length > limit) throw new BadRequestException();
  return trimmed;
}
function revision(value: unknown) {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 0 ||
    value >= 2147483647
  )
    throw new BadRequestException();
  return value;
}

/** The card that colleagues see. The account edits it, workspaces only read it. */
@Controller()
export class PeopleController {
  @Get("me/card") own(@Req() req: Request) {
    return transaction(async (db) => {
      const user = await currentUser(db, session(req));
      const { rows } = await db.query(
        `SELECT ${cardColumns} FROM person_cards WHERE user_id=$1`,
        [user.id],
      );
      return rows[0] ?? { title: "", about: "", version: 0, photo: null };
    });
  }

  @Put("me/card") change(
    @Req() req: Request,
    @Body()
    input: { title?: unknown; about?: unknown; version?: unknown } | null,
  ) {
    const title = text(input?.title, 80),
      about = text(input?.about, 280),
      version = revision(input?.version);
    return this.save(
      req,
      version,
      "INSERT INTO person_cards(user_id,title,about) VALUES($1,$2,$3)",
      "UPDATE person_cards SET title=$2,about=$3,version=version+1 WHERE user_id=$1 AND version=$4",
      [title, about],
    );
  }

  @Put("me/photo") async changePhoto(
    @Req() req: Request,
    @Body() input: { png?: unknown; version?: unknown } | null,
  ) {
    const version = revision(input?.version),
      png = input?.png;
    let photo: Buffer | null = null;
    if (png !== null) {
      if (typeof png !== "string") throw new BadRequestException();
      // The session is checked before the scanner does any work.
      await transaction((db) => currentUser(db, session(req)));
      photo = Buffer.from(png, "base64");
      if (photo.length > maximumPhotoBytes || photo.toString("base64") !== png)
        throw new BadRequestException("Invalid photo");
      attachmentContentType("photo.png", photo);
      if (photo.readUInt32BE(16) > 512 || photo.readUInt32BE(20) > 512)
        throw new BadRequestException("Photo exceeds 512 pixels");
      if (!process.env.CLAMAV_HOST || !process.env.CLAMAV_PORT)
        throw new ServiceUnavailableException("Scanner unavailable");
      await scanAttachment(photo);
    }
    return this.save(
      req,
      version,
      "INSERT INTO person_cards(user_id,photo,photo_revision) VALUES($1,$2,1)",
      "UPDATE person_cards SET photo=$2,photo_revision=photo_revision+1,version=version+1 WHERE user_id=$1 AND version=$3",
      [photo],
    );
  }

  private save(
    req: Request,
    version: number,
    insert: string,
    update: string,
    values: unknown[],
  ) {
    return transaction(async (db: PoolClient) => {
      const user = await currentUser(db, session(req));
      const { rows } = await db.query(
        `${version ? update : insert + " ON CONFLICT DO NOTHING"} RETURNING ${cardColumns}`,
        [user.id, ...values, ...(version ? [version] : [])],
      );
      if (!rows[0]) throw new ConflictException();
      return rows[0];
    });
  }

  @Get("workspaces/:workspace/people/:person") read(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("person", ParseUUIDPipe) person: string,
  ) {
    return inWorkspace(session(req), workspace, "overview", async (db) => {
      const { rows } = await db.query(
        "SELECT read_person_card($1,$2) AS card",
        [workspace, person],
      );
      if (!rows[0].card) throw new NotFoundException();
      return rows[0].card;
    });
  }

  @Get("workspaces/:workspace/people/:person/photo") async photo(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("person", ParseUUIDPipe) person: string,
  ) {
    const photo = await inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db) => {
        const { rows } = await db.query<{ photo: Buffer | null }>(
          "SELECT read_person_photo($1,$2) AS photo",
          [workspace, person],
        );
        return rows[0].photo;
      },
      { recordActivity: false },
    );
    if (!photo) throw new NotFoundException();
    // The address carries the photo revision, so a short private cache is safe.
    res
      .setHeader("Cache-Control", "private, max-age=300")
      .setHeader("X-Content-Type-Options", "nosniff")
      .type("image/png")
      .send(photo);
  }
}
