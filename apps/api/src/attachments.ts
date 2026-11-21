import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpException,
  Patch,
  NotFoundException,
  Param,
  Post,
  ParseUUIDPipe,
  Put,
  Req,
  Res,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import type { Request, Response } from "express";
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import type { PoolClient } from "pg";
import { inWorkspace } from "./database.js";
import { attachmentContentType } from "./attachment-format.js";
import { uuid } from "./creation.js";
import { session } from "./identity.js";

const env = process.env;
const bucket = env.S3_BUCKET;
const storage =
  env.S3_ENDPOINT &&
  bucket &&
  env.S3_ACCESS_KEY_ID &&
  env.S3_SECRET_ACCESS_KEY &&
  env.CLAMAV_HOST &&
  env.CLAMAV_PORT
    ? new S3Client({
        endpoint: env.S3_ENDPOINT,
        region: "us-east-1",
        forcePathStyle: true,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
        maxAttempts: 2,
      })
    : null;
async function pageAccess(
  db: PoolClient,
  w: string,
  page: string,
  readOnly = false,
) {
  if (
    !(
      await db.query(
        "SELECT 1 FROM visible_note_pages WHERE workspace_id=$1 AND id=$2 AND NOT archived AND (owned OR $3)",
        [w, page, readOnly],
      )
    ).rowCount
  )
    throw new NotFoundException();
  return Boolean(
    storage &&
    (
      await db.query(
        "SELECT 1 FROM workspace_modules m JOIN workspace_storage_policies p USING(workspace_id) WHERE m.workspace_id=$1 AND m.module='storage'",
        [w],
      )
    ).rowCount,
  );
}
async function scan(bytes: Buffer) {
  return new Promise<void>((resolve, reject) => {
    const socket = createConnection({
      host: env.CLAMAV_HOST,
      port: Number(env.CLAMAV_PORT),
    });
    let reply = "";
    const timer = setTimeout(
      () => socket.destroy(new Error("Scan timeout")),
      20000,
    );
    socket.on("error", () =>
      reject(new ServiceUnavailableException("Scanner unavailable")),
    );
    socket.once("close", () => {
      clearTimeout(timer);
      if (reply === "stream: OK\0") resolve();
      else if (reply.startsWith("stream: ") && reply.endsWith(" FOUND\0"))
        reject(new BadRequestException("File rejected"));
      else reject(new ServiceUnavailableException("Incomplete scan"));
    });
    socket.on("data", (chunk: Buffer) => {
      reply += chunk.toString("ascii");
      if (reply.includes("\0") || reply.length > 2048) socket.destroy();
    });
    socket.once("connect", () => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      socket.write(
        Buffer.concat([
          Buffer.from("zINSTREAM\0"),
          length,
          bytes,
          Buffer.alloc(4),
        ]),
      );
    });
  });
}
function decodeFile(body: { filename: string; data: string }) {
  if (
    typeof body?.filename !== "string" ||
    !/^[\p{L}\p{N} _().-]{1,116}\.(txt|png)$/iu.test(body.filename) ||
    typeof body.data !== "string" ||
    body.data.length > 2796204
  )
    throw new BadRequestException();
  const bytes = Buffer.from(body.data, "base64");
  if (
    !bytes.length ||
    bytes.length > 2097152 ||
    bytes.toString("base64") !== body.data
  )
    throw new BadRequestException();
  const contentType = attachmentContentType(body.filename, bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { bytes, contentType, digest };
}
abstract class StoredFilesController {
  abstract readonly module: "notes" | "storage" | "tasks";
  abstract readonly parentColumn: "page_id" | "folder_id" | "task_id";
  async access(
    db: PoolClient,
    w: string,
    id: string,
    action: "read" | "manage" | "upload" = "manage",
  ) {
    if (this.module === "notes")
      return pageAccess(db, w, id, action === "read");
    if (this.module === "tasks") {
      if (
        !(
          await db.query(
            "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND (NOT $3::boolean OR NOT shared OR assignee_id=app_user_id())",
            [w, id, action === "upload"],
          )
        ).rowCount
      )
        throw new NotFoundException();
      return Boolean(
        storage &&
        (await db.query("SELECT 1 WHERE storage_enabled($1)", [w])).rowCount,
      );
    }
    if (
      !(
        await db.query("SELECT 1 WHERE can_access_folder($1,$2,$3)", [
          w,
          id,
          action !== "read",
        ])
      ).rowCount
    )
      throw new NotFoundException();
    return Boolean(storage);
  }
  objectKey(w: string, parent: string, id: string) {
    return (
      this.module === "storage"
        ? [w, "folders", parent, id]
        : this.module === "tasks"
          ? [w, "tasks", parent, id]
          : [w, parent, id]
    )
      .join("/")
      .toLowerCase();
  }

  @Get() list(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
  ) {
    return inWorkspace(session(req), w, this.module, async (db) => {
      const enabled = await this.access(db, w, page, "read");
      return {
        enabled,
        ...(enabled
          ? {
              usage: (
                await db.query(
                  "SELECT used_bytes::text,quota_bytes::text FROM managed_attachment_usage($1)",
                  [w],
                )
              ).rows[0],
            }
          : {}),
        files: enabled
          ? (
              await db.query(
                `SELECT id,filename,size_bytes,file_revision,replacement_for,expected_revision,ready,trashed_at,purging,shared_with_page,sharing_revision
                 ${this.module === "tasks" ? ",shared_with_task,owner_id=app_user_id() AS can_manage" : ""}
                 FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 ORDER BY filename,id`,
                [w, page],
              )
            ).rows
          : [],
      };
    });
  }
  @Put(":id") async upload(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { filename: string; data: string },
  ) {
    const { bytes, contentType, digest } = decodeFile(body);
    const token = session(req);
    const ready = await inWorkspace(token, w, this.module, async (db, user) => {
      if (!(await this.access(db, w, page, "upload")))
        throw new NotFoundException();
      await db.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,6842))",
        [w],
      );
      const existing = (
        await db.query(
          "SELECT * FROM note_attachments WHERE workspace_id=$1 AND id=$2",
          [w, id],
        )
      ).rows[0];
      if (existing) {
        if (
          existing.replacement_for ||
          (this.module === "tasks" && existing.owner_id !== user) ||
          existing.trashed_at ||
          existing[this.parentColumn] !== page.toLowerCase() ||
          existing.filename !== body.filename ||
          existing.digest !== digest
        )
          throw new ConflictException();
        return existing.ready;
      }
      if (
        !(
          await db.query("SELECT 1 WHERE attachment_capacity($1,$2)", [
            w,
            bytes.length,
          ])
        ).rowCount
      )
        throw new HttpException("Workspace quota reached", 413);
      const inserted = await db.query(
        `INSERT INTO note_attachments(workspace_id,${this.parentColumn},owner_id,id,filename,size_bytes,digest,object_id) VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $8 THEN gen_random_uuid() END) ON CONFLICT DO NOTHING`,
        [
          w,
          page,
          user,
          id,
          body.filename,
          bytes.length,
          digest,
          this.module === "storage",
        ],
      );
      if (!inserted.rowCount) throw new ConflictException();
      return false;
    });
    if (!ready)
      await inWorkspace(token, w, this.module, async (db) => {
        if (!(await this.access(db, w, page, "upload")))
          throw new NotFoundException();
        const row = (
          await db.query(
            `SELECT digest,ready,object_id,replacement_for FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND trashed_at IS NULL FOR UPDATE`,
            [w, page, id],
          )
        ).rows[0];
        if (!row || row.replacement_for || row.digest !== digest)
          throw new ConflictException();
        if (row.ready) return;
        await scan(bytes);
        await storage!.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: this.objectKey(w, page, row.object_id ?? id),
            Body: bytes,
            ContentType: contentType,
          }),
          { abortSignal: AbortSignal.timeout(15000) },
        );
        await db.query(
          "UPDATE note_attachments SET ready=true WHERE workspace_id=$1 AND id=$2",
          [w, id],
        );
      });
    return {
      id,
      filename: body.filename,
      size_bytes: bytes.length,
      ready: true,
    };
  }
  @Get(":id") async download(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const file = await inWorkspace(session(req), w, this.module, async (db) => {
      if (!(await this.access(db, w, page, "read")))
        throw new NotFoundException();
      const row = (
        await db.query(
          `SELECT filename,digest,object_id FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND ready AND trashed_at IS NULL`,
          [w, page, id],
        )
      ).rows[0];
      if (!row) throw new NotFoundException();
      const object = await storage!.send(
        new GetObjectCommand({
          Bucket: bucket,
          Key: this.objectKey(w, page, row.object_id ?? id),
        }),
        { abortSignal: AbortSignal.timeout(15000) },
      );
      const bytes = Buffer.from(await object.Body!.transformToByteArray());
      if (createHash("sha256").update(bytes).digest("hex") !== row.digest)
        throw new ServiceUnavailableException();
      return { bytes, name: row.filename };
    });
    res
      .attachment(file.name)
      .set("X-Content-Type-Options", "nosniff")
      .send(file.bytes);
  }
  @Post(":id/restore") restore(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, this.module, async (db) => {
      if (!(await this.access(db, w, page))) throw new NotFoundException();
      if (
        !(
          await db.query(
            `UPDATE note_attachments SET trashed_at=NULL WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND ready AND NOT purging`,
            [w, page, id],
          )
        ).rowCount
      )
        throw new NotFoundException();
      return { id };
    });
  }
  @Delete(":id") remove(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, this.module, async (db) => {
      if (!(await this.access(db, w, page))) throw new NotFoundException();
      if (
        (
          await db.query(
            `UPDATE note_attachments SET trashed_at=coalesce(trashed_at,clock_timestamp()),
             sharing_revision=sharing_revision+(shared_with_page OR shared_with_task)::integer,shared_with_page=false,shared_with_task=false
             WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND ready`,
            [w, page, id],
          )
        ).rowCount
      )
        return { id };
      const removed = (
        await db.query(
          `DELETE FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND NOT ready RETURNING object_id`,
          [w, page, id],
        )
      ).rows[0];
      if (removed) {
        await storage!.send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: this.objectKey(w, page, removed.object_id ?? id),
          }),
          { abortSignal: AbortSignal.timeout(15000) },
        );
      }
      return { id };
    });
  }
  @Delete(":id/purge") async purge(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    const token = session(req);
    const reserved = await inWorkspace(
      token,
      w,
      this.module,
      async (db) => {
        if (!(await this.access(db, w, page))) throw new NotFoundException();
        const row = (
          await db.query(
            `SELECT a.trashed_at IS NOT NULL AND NOT p.deletion_hold AND a.trashed_at+make_interval(days=>p.retention_days)<=now() AS eligible FROM note_attachments a JOIN workspace_storage_policies p USING(workspace_id) WHERE a.workspace_id=$1 AND a.${this.parentColumn}=$2 AND a.id=$3 FOR UPDATE OF a`,
            [w, page, id],
          )
        ).rows[0];
        if (!row) return false;
        if (!row.eligible)
          throw new ConflictException("Retention policy prevents deletion");
        await db.query(
          `UPDATE note_attachments SET purging=true WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3`,
          [w, page, id],
        );
        return true;
      },
      { changeAccess: true },
    );
    if (!reserved) return { id };
    return inWorkspace(
      token,
      w,
      this.module,
      async (db) => {
        if (!(await this.access(db, w, page))) throw new NotFoundException();
        const row = (
          await db.query(
            `SELECT object_id,trashed_at<=clock_timestamp()-current_storage_retention($1) AS eligible FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND purging FOR UPDATE`,
            [w, page, id],
          )
        ).rows[0];
        if (!row) return { id };
        if (!row.eligible)
          throw new ConflictException("Retention policy prevents deletion");
        await storage!.send(
          new DeleteObjectCommand({
            Bucket: bucket,
            Key: this.objectKey(w, page, row.object_id ?? id),
          }),
          { abortSignal: AbortSignal.timeout(15000) },
        );
        await db.query(
          `DELETE FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3`,
          [w, page, id],
        );
        return { id };
      },
      { changeAccess: true },
    );
  }
}
@Controller("workspaces/:workspace/notes/:page/attachments")
export class AttachmentController extends StoredFilesController {
  readonly module = "notes";
  readonly parentColumn = "page_id";
  @Put(":id/sharing") sharing(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { shared: boolean; revision: number },
  ) {
    if (
      typeof body?.shared !== "boolean" ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 0
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "notes",
      async (db, user) => {
        if (!(await pageAccess(db, w, page))) throw new NotFoundException();
        const row = (
          await db.query(
            "SELECT shared_with_page,sharing_revision FROM note_attachments WHERE workspace_id=$1 AND page_id=$2 AND id=$3 AND ready AND trashed_at IS NULL FOR UPDATE",
            [w, page, id],
          )
        ).rows[0];
        if (!row) throw new NotFoundException();
        if (row.shared_with_page !== body.shared) {
          if (row.sharing_revision !== body.revision)
            throw new ConflictException();
          await db.query(
            "UPDATE note_attachments SET shared_with_page=$4,sharing_revision=sharing_revision+1 WHERE workspace_id=$1 AND page_id=$2 AND id=$3",
            [w, page, id, body.shared],
          );
          await db.query(
            "INSERT INTO attachment_access_events(workspace_id,page_id,file_id,actor_id,shared) VALUES($1,$2,$3,$4,$5)",
            [w, page, id, user, body.shared],
          );
        }
        return {
          id,
          shared_with_page: body.shared,
          sharing_revision:
            row.sharing_revision + Number(row.shared_with_page !== body.shared),
        };
      },
      { changeAccess: true },
    );
  }
}
@Controller("workspaces/:workspace/tasks/:page/attachments")
export class TaskFilesController extends StoredFilesController {
  readonly module = "tasks";
  readonly parentColumn = "task_id";

  @Put(":id/sharing") sharing(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) task: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { shared: boolean; revision: number },
  ) {
    if (
      typeof body?.shared !== "boolean" ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 0
    )
      throw new BadRequestException();
    return inWorkspace(
      session(req),
      w,
      "tasks",
      async (db, user) => {
        if (!(await this.access(db, w, task))) throw new NotFoundException();
        const {
          rows: [file],
        } = await db.query(
          "SELECT shared_with_task,sharing_revision FROM note_attachments WHERE workspace_id=$1 AND task_id=$2 AND id=$3 AND owner_id=$4 AND ready AND trashed_at IS NULL FOR UPDATE",
          [w, task, id, user],
        );
        if (!file) throw new NotFoundException();
        if (file.shared_with_task === body.shared)
          return { revision: file.sharing_revision };
        if (file.sharing_revision !== body.revision)
          throw new ConflictException();
        const {
          rows: [updated],
        } = await db.query(
          "UPDATE note_attachments SET shared_with_task=$4,sharing_revision=sharing_revision+1 WHERE workspace_id=$1 AND task_id=$2 AND id=$3 RETURNING sharing_revision AS revision",
          [w, task, id, body.shared],
        );
        await db.query(
          "INSERT INTO task_attachment_access_events(workspace_id,task_id,file_id,actor_id,shared) VALUES($1,$2,$3,$4,$5)",
          [w, task, id, user, body.shared],
        );
        return updated;
      },
      { changeAccess: true },
    );
  }
}
@Controller("workspaces/:workspace/storage/folders/:page/files")
export class FolderFilesController extends StoredFilesController {
  readonly module = "storage";
  readonly parentColumn = "folder_id";
  @Patch(":id/content") async replace(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body()
    body: {
      filename: string;
      data: string;
      revision: number;
      upload_id: string;
    },
  ) {
    if (
      !Number.isSafeInteger(body?.revision) ||
      body.revision < 1 ||
      typeof body.upload_id !== "string" ||
      !uuid.test(body.upload_id) ||
      body.upload_id.toLowerCase() === id.toLowerCase()
    )
      throw new BadRequestException();
    const { bytes, contentType, digest } = decodeFile(body);
    const token = session(req);
    const target = async (db: PoolClient) => {
      if (!(await this.access(db, w, folder))) throw new NotFoundException();
      const row = (
        await db.query(
          "SELECT * FROM note_attachments WHERE workspace_id=$1 AND folder_id=$2 AND id=$3 AND ready AND trashed_at IS NULL FOR UPDATE",
          [w, folder, id],
        )
      ).rows[0];
      if (!row) throw new NotFoundException();
      if (row.filename !== body.filename) throw new ConflictException();
      if (row.digest !== digest && row.file_revision !== body.revision)
        throw new ConflictException();
      return row;
    };
    const reserved = await inWorkspace(
      token,
      w,
      "storage",
      async (db, user) => {
        await db.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text,6842))",
          [w],
        );
        const row = await target(db);
        if (row.digest === digest) return false;
        const previous = (
          await db.query(
            "SELECT * FROM note_attachments WHERE workspace_id=$1 AND id=$2",
            [w, body.upload_id],
          )
        ).rows[0];
        if (previous) {
          if (
            previous.replacement_for !== row.id ||
            previous.expected_revision !== body.revision ||
            previous.digest !== digest ||
            previous.owner_id !== user
          )
            throw new ConflictException();
          return true;
        }
        if (
          !(
            await db.query("SELECT 1 WHERE attachment_capacity($1,$2)", [
              w,
              bytes.length,
            ])
          ).rowCount
        )
          throw new HttpException("Workspace quota reached", 413);
        const reservation = await db.query(
          "INSERT INTO note_attachments(workspace_id,folder_id,id,owner_id,filename,object_id,size_bytes,digest,replacement_for,expected_revision) VALUES($1,$2,$3,$4,$5,gen_random_uuid(),$6,$7,$8,$9) ON CONFLICT DO NOTHING",
          [
            w,
            folder,
            body.upload_id,
            user,
            row.filename,
            bytes.length,
            digest,
            id,
            body.revision,
          ],
        );
        if (!reservation.rowCount) throw new ConflictException();
        return true;
      },
    );
    if (reserved)
      await inWorkspace(token, w, "storage", async (db, user) => {
        const row = await target(db);
        const draft = (
          await db.query(
            "SELECT * FROM note_attachments WHERE workspace_id=$1 AND id=$2 AND folder_id=$3 AND replacement_for=$4 AND owner_id=$5 FOR UPDATE",
            [w, body.upload_id, folder, id, user],
          )
        ).rows[0];
        if (!draft && row.digest === digest) return;
        if (
          !draft ||
          draft.digest !== digest ||
          draft.expected_revision !== body.revision ||
          row.file_revision !== body.revision
        )
          throw new ConflictException();
        await scan(bytes);
        await storage!.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: this.objectKey(w, folder, draft.object_id),
            Body: bytes,
            ContentType: contentType,
          }),
          { abortSignal: AbortSignal.timeout(15000) },
        );
        // Keep the prior object recoverable under the workspace retention policy.
        await db.query(
          "UPDATE note_attachments SET object_id=$4,digest=$5,size_bytes=$6,file_revision=file_revision+1 WHERE workspace_id=$1 AND folder_id=$2 AND id=$3",
          [w, folder, id, draft.object_id, digest, bytes.length],
        );
        await db.query(
          "UPDATE note_attachments SET object_id=$4,digest=$5,size_bytes=$6,ready=true,trashed_at=now(),replacement_for=NULL,expected_revision=NULL WHERE workspace_id=$1 AND folder_id=$2 AND id=$3",
          [
            w,
            folder,
            body.upload_id,
            row.object_id,
            row.digest,
            row.size_bytes,
          ],
        );
      });
    return { id };
  }
}
