import { S3Client } from "@aws-sdk/client-s3";
import pg from "pg";
import { purgeRetainedFiles } from "../../scripts/storage-retention.mjs";
import { runWorker } from "../worker-runtime.mjs";

const {
  STORAGE_WORKER_DATABASE_URL,
  STORAGE_WORKER_INTERVAL_MS = "30000",
  STORAGE_WORKER_HEALTH_PORT = "4322",
  S3_BUCKET,
  S3_ENDPOINT,
  S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY,
} = process.env;
const interval = Number(STORAGE_WORKER_INTERVAL_MS);
if (
  !STORAGE_WORKER_DATABASE_URL ||
  !S3_BUCKET ||
  !S3_ENDPOINT ||
  !S3_ACCESS_KEY_ID ||
  !S3_SECRET_ACCESS_KEY ||
  !Number.isSafeInteger(interval) ||
  interval < 1000 ||
  interval > 2147483647
) {
  throw new Error(
    "Configure the Storage worker login, object store and polling interval.",
  );
}

const database = new pg.Pool({
  connectionString: STORAGE_WORKER_DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 2500,
  query_timeout: 19000,
  statement_timeout: 18000,
});
database.on("error", () => console.warn("Storage worker database unavailable"));
const objects = new S3Client({
  endpoint: S3_ENDPOINT,
  forcePathStyle: true,
  region: "us-east-1",
  credentials: {
    accessKeyId: S3_ACCESS_KEY_ID,
    secretAccessKey: S3_SECRET_ACCESS_KEY,
  },
});
let previous = null;

await runWorker({
  name: "Storage worker",
  port: Number(STORAGE_WORKER_HEALTH_PORT),
  async close() {
    objects.destroy();
    await database.end();
  },
  async cycle() {
    const connection = await database.connect();
    try {
      const {
        rows: [{ workspace }],
      } = await connection.query(
        "SELECT next_storage_maintenance_workspace($1) AS workspace",
        [previous],
      );
      previous = workspace;
      if (!workspace) return interval;
      await connection.query("SELECT check_storage_quota_level($1)", [
        workspace,
      ]);
      await purgeRetainedFiles(connection, objects, S3_BUCKET, workspace, 10);
      return 0;
    } finally {
      connection.release();
    }
  },
});
