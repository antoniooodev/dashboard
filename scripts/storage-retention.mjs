import pg from "pg";
import { S3Client, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { pathToFileURL } from "node:url";

export async function purgeRetainedFiles(
  db,
  objects,
  bucket,
  workspace,
  limit,
) {
  if (
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(workspace) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 1000
  )
    throw new Error(
      "Expected a workspace UUID and a batch size between 1 and 1000.",
    );
  let removed = 0;
  for (let i = 0; i < limit; i++) {
    const {
      rows: [{ id }],
    } = await db.query("SELECT reserve_retained_file($1) AS id", [workspace]);
    if (!id) break;
    await db.query("BEGIN");
    try {
      const {
        rows: [{ key }],
      } = await db.query("SELECT lock_retained_object($1,$2) AS key", [
        workspace,
        id,
      ]);
      if (key) {
        await objects.send(
          new DeleteObjectCommand({ Bucket: bucket, Key: key }),
          { abortSignal: AbortSignal.timeout(15000) },
        );
        const {
          rows: [{ finished }],
        } = await db.query("SELECT finish_retained_object($1,$2) AS finished", [
          workspace,
          id,
        ]);
        if (!finished)
          throw new Error("Retention state changed during deletion.");
      }
      await db.query("COMMIT");
      if (key) removed++;
    } catch (e) {
      await db.query("ROLLBACK");
      throw e;
    }
  }
  return removed;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const {
    STORAGE_WORKER_DATABASE_URL,
    S3_BUCKET,
    S3_ENDPOINT,
    S3_ACCESS_KEY_ID,
    S3_SECRET_ACCESS_KEY,
  } = process.env;
  if (
    !STORAGE_WORKER_DATABASE_URL ||
    !S3_BUCKET ||
    !S3_ENDPOINT ||
    !S3_ACCESS_KEY_ID ||
    !S3_SECRET_ACCESS_KEY
  )
    throw new Error(
      "Configure the dedicated retention login and object-store credentials.",
    );
  const db = new pg.Client({ connectionString: STORAGE_WORKER_DATABASE_URL });
  const objects = new S3Client({
    endpoint: S3_ENDPOINT,
    forcePathStyle: true,
    region: "us-east-1",
    credentials: {
      accessKeyId: S3_ACCESS_KEY_ID,
      secretAccessKey: S3_SECRET_ACCESS_KEY,
    },
  });
  try {
    await db.connect();
    const workspace = process.argv[2];
    const count = await purgeRetainedFiles(
      db,
      objects,
      S3_BUCKET,
      workspace,
      Number(process.argv[3] ?? 50),
    );
    console.log("Removed " + count + " retained objects.");
  } finally {
    await db.end();
    objects.destroy();
  }
}
