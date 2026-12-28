import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Delete,
  Get,
  HttpCode,
  HttpException,
  Patch,
  NotFoundException,
  Param,
  Post,
  ParseIntPipe,
  ParseUUIDPipe,
  Put,
  Query,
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
import { createHash, randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import type { PoolClient } from "pg";
import { digest, inWorkspace, transaction } from "./database.js";
import { attachmentContentType } from "./attachment-format.js";
import {
  isLibraryIndexable,
  librarySearchText,
} from "./library-search-text.js";
import { uuid } from "./creation.js";
import { session } from "./identity.js";
import { archiveLimit } from "./zip-archive.js";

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
export { scan as scanAttachment };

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
/** Names that people give to files. The extension decides how bytes are checked. */
export const libraryFilename =
  /^[\p{L}\p{N} _().,&'+-]{1,114}\.(txt|csv|png|jpe?g|pdf|md|docx|xlsx|pptx|zip)$/iu;
const attachmentFilename =
  /^[\p{L}\p{N} _().-]{1,114}\.(txt|csv|png|jpe?g|pdf|md|docx|xlsx|pptx)$/iu;

/** Checked bytes with what the service keeps about them. */
interface NewFile {
  bytes: Buffer;
  contentType: string;
  digest: string;
}

function decodeFile(
  body: { filename: string; data: string },
  library = false,
): NewFile {
  if (typeof body?.filename !== "string") throw new BadRequestException();
  const limit = !library
    ? 2 * 1048576
    : /\.zip$/i.test(body.filename)
      ? archiveLimit
      : 10 * 1048576;
  if (
    !(library ? libraryFilename : attachmentFilename).test(body.filename) ||
    typeof body.data !== "string" ||
    body.data.length > Math.ceil(limit / 3) * 4
  )
    throw new BadRequestException();
  const bytes = Buffer.from(body.data, "base64");
  if (
    !bytes.length ||
    bytes.length > limit ||
    bytes.toString("base64") !== body.data
  )
    throw new BadRequestException();
  const contentType = attachmentContentType(body.filename, bytes, library);
  const digest = createHash("sha256").update(bytes).digest("hex");
  return { bytes, contentType, digest };
}

function sendDownload(res: Response, file: { bytes: Buffer; name: string }) {
  res
    .attachment(file.name)
    .set("X-Content-Type-Options", "nosniff")
    .send(file.bytes);
}

/** The place of a library file in the object store. */
export const libraryObject = (w: string, folder: string, object: string) =>
  [w, "folders", folder, object].join("/").toLowerCase();

/** A storage that fails or cannot be reached is not a fault of the request. */
function storageError(error: unknown): never {
  console.warn(
    "The file storage failed: " +
      (error instanceof Error ? error.name : "unknown error"),
  );
  throw new ServiceUnavailableException("Storage unavailable");
}

/** Checks a file and stores it. */
export async function storeFileObject(
  key: string,
  bytes: Buffer,
  contentType: string,
) {
  await scan(bytes);
  if (!storage) throw new ServiceUnavailableException();
  await storage
    .send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: bytes,
        ContentType: contentType,
      }),
      { abortSignal: AbortSignal.timeout(15000) },
    )
    .catch(storageError);
}

export async function readFileObject(
  key: string,
  row: { digest: string; filename: string },
) {
  if (!storage) throw new ServiceUnavailableException();
  const bytes = await storage
    .send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
      abortSignal: AbortSignal.timeout(15000),
    })
    .then(async ({ Body }) => Buffer.from(await Body!.transformToByteArray()))
    .catch(storageError);
  if (createHash("sha256").update(bytes).digest("hex") !== row.digest)
    throw new ServiceUnavailableException();
  return { bytes, name: row.filename };
}

function externalLinkError(error: unknown): never {
  if (error instanceof Error && "code" in error) {
    if (error.code === "PT404") throw new NotFoundException();
    if (error.code === "PT400")
      throw new BadRequestException("Invalid file link");
    if (error.code === "PT409")
      throw new ConflictException("File link request conflicts");
    if (error.code === "PT428")
      throw new HttpException(
        "Recent multifactor authentication required",
        428,
      );
  }
  throw error;
}

abstract class StoredFilesController {
  abstract readonly module: "notes" | "storage" | "tasks" | "finance";
  abstract readonly parentColumn:
    "page_id" | "folder_id" | "task_id" | "expense_id";
  async access(
    db: PoolClient,
    w: string,
    id: string,
    action: "read" | "manage" | "upload" = "manage",
  ) {
    if (this.module === "finance") {
      const {
        rows: [{ allowed }],
      } = await db.query<{ allowed: boolean }>(
        action === "read"
          ? "SELECT finance_receipt_access($1,$2,'read') AS allowed"
          : "SELECT lock_finance_receipt_draft($1,$2,$3) AS allowed",
        action === "read" ? [w, id] : [w, id, action === "upload"],
      );
      if (!allowed) throw new NotFoundException();
      return Boolean(storage);
    }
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
          : this.module === "finance"
            ? [w, "finance-receipts", parent, id]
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
      if (this.module === "finance") {
        if (!enabled) return { enabled: false };
        const {
          rows: [result],
        } = await db.query<{
          writable: boolean;
          removable: boolean;
          items: {
            id: string;
            filename: string;
            size_bytes: number;
            ready: boolean;
          }[];
        }>(
          `SELECT finance_receipt_access($1,$2,'upload') AS writable,
            finance_receipt_access($1,$2,'manage') AS removable,
            coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.filename,r.id) FROM (
              SELECT id,filename,size_bytes,ready FROM note_attachments
              WHERE workspace_id=$1 AND expense_id=$2 AND trashed_at IS NULL
            ) r),'[]'::jsonb) AS items`,
          [w, page],
        );
        if (!result.writable && !result.items.length) return { enabled: false };
        return { enabled: true, ...result };
      }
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
              ...(this.module === "storage" &&
                (
                  await db.query(
                    "SELECT can_issue_storage_external_link($1,$2) AS allowed",
                    [w, page],
                  )
                ).rows[0].allowed && { external_links: true }),
            }
          : {}),
        files: enabled
          ? (
              await db.query(
                `SELECT id,filename,size_bytes,file_revision,replacement_for,expected_revision,ready,trashed_at,purging,shared_with_page,sharing_revision
                 ${this.module === "tasks" ? ",shared_with_task,owner_id=app_user_id() AS can_manage" : ""}
                 ${this.module === "storage" ? ",search_document IS NOT NULL AS indexed" : ""}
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
    const file = decodeFile(body, this.module === "storage");
    return this.store(session(req), w, page, id, body.filename, file);
  }

  /** Reserves the space, checks the file and stores it. A retry is harmless. */
  async store(
    token: string,
    w: string,
    page: string,
    id: string,
    filename: string,
    { bytes, contentType, digest }: NewFile,
  ) {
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
          existing.filename !== filename ||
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
          filename,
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
        await storeFileObject(
          this.objectKey(w, page, row.object_id ?? id),
          bytes,
          contentType,
        );
        await db.query(
          "UPDATE note_attachments SET ready=true,search_document=to_tsvector('simple',$3::text) WHERE workspace_id=$1 AND id=$2",
          [
            w,
            id,
            this.module === "storage"
              ? await librarySearchText(db, w, page, filename, bytes)
              : null,
          ],
        );
      });
    return {
      id,
      filename,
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
          `SELECT filename,digest,object_id,stored_under FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND ready AND trashed_at IS NULL`,
          [w, page, id],
        )
      ).rows[0];
      if (!row) throw new NotFoundException();
      return this.readObject(
        w,
        row.stored_under ?? page,
        row.object_id ?? id,
        row,
      );
    });
    sendDownload(res, file);
  }

  protected async readObject(
    w: string,
    page: string,
    objectId: string,
    row: { digest: string; filename: string },
  ) {
    return readFileObject(this.objectKey(w, page, objectId), row);
  }
  @Post(":id/restore") restore(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    if (this.module === "finance") throw new NotFoundException();
    return inWorkspace(session(req), w, this.module, async (db) => {
      if (!(await this.access(db, w, page))) throw new NotFoundException();
      if (
        !(
          await db.query(
            `UPDATE note_attachments SET trashed_at=NULL,version_of=NULL,version_number=NULL
              WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND ready AND NOT purging`,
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
          `DELETE FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND NOT ready RETURNING object_id,stored_under`,
          [w, page, id],
        )
      ).rows[0];
      if (removed) {
        await storage!
          .send(
            new DeleteObjectCommand({
              Bucket: bucket,
              Key: this.objectKey(
                w,
                removed.stored_under ?? page,
                removed.object_id ?? id,
              ),
            }),
            { abortSignal: AbortSignal.timeout(15000) },
          )
          .catch(storageError);
      }
      return { id };
    });
  }
  @Delete(":id/purge") async purge(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) page: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("revision", new ParseIntPipe({ optional: true })) revision?: number,
  ) {
    if (this.module === "finance") throw new NotFoundException();
    if (revision !== undefined && (revision < 1 || revision > 2147483647))
      throw new BadRequestException("Invalid file revision");
    const token = session(req);
    const reserved = await inWorkspace(
      token,
      w,
      this.module,
      async (db) => {
        if (!(await this.access(db, w, page))) throw new NotFoundException();
        const row = (
          await db.query(
            `SELECT a.file_revision,a.trashed_at<=clock_timestamp()-current_file_retention($1,a.folder_id) AS eligible FROM note_attachments a WHERE a.workspace_id=$1 AND a.${this.parentColumn}=$2 AND a.id=$3 FOR UPDATE OF a`,
            [w, page, id],
          )
        ).rows[0];
        if (!row) return false;
        if (revision !== undefined && row.file_revision !== revision)
          throw new ConflictException("File revision changed");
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
            `SELECT object_id,stored_under,trashed_at<=clock_timestamp()-current_file_retention($1,folder_id) AS eligible FROM note_attachments WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND purging FOR UPDATE`,
            [w, page, id],
          )
        ).rows[0];
        if (!row) return { id };
        if (!row.eligible)
          throw new ConflictException("Retention policy prevents deletion");
        await storage!
          .send(
            new DeleteObjectCommand({
              Bucket: bucket,
              Key: this.objectKey(
                w,
                row.stored_under ?? page,
                row.object_id ?? id,
              ),
            }),
            { abortSignal: AbortSignal.timeout(15000) },
          )
          .catch(storageError);
        await db.query(
          `WITH removed AS (
             DELETE FROM note_attachments
             WHERE workspace_id=$1 AND ${this.parentColumn}=$2 AND id=$3 AND purging
             RETURNING size_bytes
           ) INSERT INTO storage_file_purge_events(workspace_id,file_id,actor_id,source,bytes_removed)
             SELECT $1,$3,app_user_id(),$4,size_bytes FROM removed`,
          [w, page, id, this.module],
        );
        return { id };
      },
      { changeAccess: true },
    );
  }
}
@Controller("workspaces/:workspace/finance/expenses/:page/receipts")
export class ExpenseReceiptsController extends StoredFilesController {
  readonly module = "finance";
  readonly parentColumn = "expense_id";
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
@Controller(
  "workspaces/:workspace/chat/threads/:thread/messages/:sequence/files",
)
export class ChatFileDownloadController {
  @Get(":id") async download(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("thread", ParseUUIDPipe) thread: string,
    @Param("sequence", ParseIntPipe) sequence: number,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    if (sequence < 1 || sequence > 2147483647) throw new BadRequestException();
    const file = await inWorkspace(
      session(req),
      workspace,
      "storage",
      async (db) => {
        const { rows } = await db
          .query<{
            folder_id: string;
            object_id: string;
            filename: string;
            digest: string;
          }>("SELECT * FROM chat_attachment_download($1,$2,$3,$4)", [
            workspace,
            thread,
            sequence,
            id,
          ])
          .catch((error: unknown) => {
            if (
              error instanceof Error &&
              "code" in error &&
              error.code === "PT404"
            )
              throw new NotFoundException();
            throw error;
          });
        const row = rows[0];
        if (!row) throw new NotFoundException();
        return readFileObject(
          [workspace, "folders", row.folder_id, row.object_id]
            .join("/")
            .toLowerCase(),
          row,
        );
      },
    );
    sendDownload(res, file);
  }
}

@Controller("workspaces/:workspace/storage/folders/:page/files")
export class FolderFilesController extends StoredFilesController {
  readonly module = "storage";
  readonly parentColumn = "folder_id";

  @Get(":id/external-links") externalLinks(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) file: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db) => {
      const { rows } = await db
        .query("SELECT list_storage_external_links($1,$2,$3) AS items", [
          w,
          folder,
          file,
        ])
        .catch(externalLinkError);
      return { items: rows[0].items };
    });
  }

  @Put(":id/external-links/:link") issueExternalLink(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) file: string,
    @Param("link", ParseUUIDPipe) link: string,
    @Body() body: { minutes?: unknown } | null,
  ) {
    const minutes = body?.minutes;
    if (
      typeof minutes !== "number" ||
      !Number.isInteger(minutes) ||
      minutes < 5 ||
      minutes > 60
    )
      throw new BadRequestException("Invalid link duration");
    const token = session(req);
    const secret = randomBytes(32).toString("hex");
    return inWorkspace(
      token,
      w,
      "storage",
      async (db) => {
        const { rows } = await db
          .query(
            "SELECT issue_storage_external_link($1,$2,$3,$4,$5,$6,$7) AS result",
            [w, folder, file, link, digest(secret), digest(token), minutes],
          )
          .catch(externalLinkError);
        const { issued, ...result } = rows[0].result;
        return {
          ...result,
          ...(issued && {
            url: "/condivisione-file#" + w.toLowerCase() + "." + secret,
          }),
        };
      },
      { changeAccess: true },
    );
  }

  @Delete(":id/external-links/:link")
  @HttpCode(204)
  async revokeExternalLink(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) file: string,
    @Param("link", ParseUUIDPipe) link: string,
  ) {
    const token = session(req);
    await inWorkspace(
      token,
      w,
      "storage",
      async (db) => {
        await db
          .query("SELECT revoke_storage_external_link($1,$2,$3,$4,$5)", [
            w,
            folder,
            file,
            link,
            digest(token),
          ])
          .catch(externalLinkError);
      },
      { changeAccess: true },
    );
  }

  @Get(":id/versions") versions(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("before", new ParseIntPipe({ optional: true })) before?: number,
  ) {
    if (
      before !== undefined &&
      (!Number.isInteger(before) || before < 1 || before > 2147483647)
    )
      throw new BadRequestException();
    return inWorkspace(session(req), w, "storage", async (db) => {
      await this.requireActiveFile(db, w, folder, id);
      const { rows } = await db.query(
        `SELECT id,version_number,size_bytes,trashed_at AS superseded_at
        FROM note_attachments WHERE workspace_id=$1 AND folder_id=$2 AND version_of=$3 AND NOT purging
        AND ($4::integer IS NULL OR version_number<$4) ORDER BY version_number DESC LIMIT 21`,
        [w, folder, id, before ?? null],
      );
      return {
        items: rows.slice(0, 20),
        next: rows.length > 20 ? rows[19].version_number : null,
      };
    });
  }

  @Get(":id/versions/:retained") async downloadVersion(
    @Req() req: Request,
    @Res() res: Response,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("retained", ParseUUIDPipe) retained: string,
  ) {
    const file = await inWorkspace(session(req), w, "storage", async (db) => {
      await this.requireActiveFile(db, w, folder, id);
      const {
        rows: [row],
      } = await db.query(
        `SELECT filename,digest,object_id,stored_under FROM note_attachments
        WHERE workspace_id=$1 AND folder_id=$2 AND version_of=$3 AND id=$4 AND NOT purging FOR SHARE`,
        [w, folder, id, retained],
      );
      if (!row) throw new NotFoundException();
      return this.readObject(w, row.stored_under ?? folder, row.object_id, row);
    });
    sendDownload(res, file);
  }

  @Put(":id/search-index") indexExisting(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("page", ParseUUIDPipe) folder: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "storage", async (db) => {
      const row = await this.requireActiveFile(db, w, folder, id, true);
      const {
        rows: [scope],
      } = await db.query(
        "SELECT classification FROM storage_folders WHERE workspace_id=$1 AND id=$2",
        [w, folder],
      );
      if (scope?.classification === "restricted")
        throw new ForbiddenException();
      if (!isLibraryIndexable(row.filename)) throw new BadRequestException();
      if (!row.indexed) {
        const { bytes } = await this.readObject(
          w,
          row.stored_under ?? folder,
          row.object_id,
          row,
        );
        attachmentContentType(row.filename, bytes, true);
        const text = await librarySearchText(
          db,
          w,
          folder,
          row.filename,
          bytes,
        );
        if (text === null) return { indexed: false };
        await db.query(
          "UPDATE note_attachments SET search_document=to_tsvector('simple',$3::text) WHERE workspace_id=$1 AND id=$2",
          [w, id, text],
        );
      }
      return { indexed: true };
    });
  }

  private async requireActiveFile(
    db: PoolClient,
    w: string,
    folder: string,
    id: string,
    write = false,
  ) {
    if (!(await this.access(db, w, folder))) throw new NotFoundException();
    const {
      rows: [row],
    } = await db.query<{
      filename: string;
      digest: string;
      object_id: string;
      stored_under: string | null;
      indexed: boolean;
    }>(
      `SELECT filename,digest,object_id,stored_under,search_document IS NOT NULL AS indexed FROM note_attachments
        WHERE workspace_id=$1 AND folder_id=$2 AND id=$3 AND ready AND trashed_at IS NULL ${write ? "FOR UPDATE" : "FOR SHARE"}`,
      [w, folder, id],
    );
    if (!row) throw new NotFoundException();
    return row;
  }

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
    const { bytes, contentType, digest } = decodeFile(body, true);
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
        await storeFileObject(
          this.objectKey(w, folder, draft.object_id),
          bytes,
          contentType,
        );
        // Keep the prior object recoverable under the workspace retention policy.
        await db.query(
          `UPDATE note_attachments SET object_id=$4,digest=$5,size_bytes=$6,file_revision=file_revision+1,replaced_at=now(),stored_under=NULL,
            search_document=to_tsvector('simple',$7::text) WHERE workspace_id=$1 AND folder_id=$2 AND id=$3`,
          [
            w,
            folder,
            id,
            draft.object_id,
            digest,
            bytes.length,
            await librarySearchText(db, w, folder, row.filename, bytes),
          ],
        );
        await db.query(
          `UPDATE note_attachments SET object_id=$4,digest=$5,size_bytes=$6,ready=true,trashed_at=now(),replacement_for=NULL,expected_revision=NULL,
            version_of=$7,version_number=$8,search_document=$9,stored_under=$10 WHERE workspace_id=$1 AND folder_id=$2 AND id=$3`,
          [
            w,
            folder,
            body.upload_id,
            row.object_id,
            row.digest,
            row.size_bytes,
            row.id,
            row.file_revision,
            row.search_document,
            row.stored_under,
          ],
        );
      });
    return { id };
  }
}

@Controller("storage/shared-download")
export class SharedFileDownloadController {
  @Post()
  @HttpCode(200)
  async downloadShared(
    @Body() body: { workspace?: unknown; token?: unknown } | null,
    @Res() res: Response,
  ) {
    if (
      typeof body?.workspace !== "string" ||
      !uuid.test(body.workspace) ||
      typeof body.token !== "string" ||
      !/^[0-9a-f]{64}$/.test(body.token)
    )
      throw new NotFoundException();
    const workspace = body.workspace.toLowerCase();
    const tokenHash = digest(body.token);
    const file = await transaction(async (db) => {
      const {
        rows: [row],
      } = await db.query<{
        folder_id: string;
        object_id: string;
        filename: string;
        digest: string;
      }>("SELECT * FROM resolve_storage_external_link($1,$2)", [
        workspace,
        tokenHash,
      ]);
      if (!storage || !row) throw new NotFoundException();
      return readFileObject(
        [workspace, "folders", row.folder_id, row.object_id].join("/"),
        row,
      );
    });
    sendDownload(res, file);
  }
}
