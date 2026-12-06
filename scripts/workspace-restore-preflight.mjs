import pg from "pg";
import {
  captureWorkspaceManifest,
  compareCutoverManifests,
  compareWorkspaceManifests,
  RestorePreflightError,
} from "./workspace-restore-manifest.mjs";
import { verifyWorkspaceObjects } from "./workspace-restore-objects.mjs";

function databaseUrl(name) {
  try {
    const url = new URL(process.env[name]);
    if (["postgres:", "postgresql:"].includes(url.protocol) && url.hostname)
      return url.href;
  } catch {
    // Keep connection details out of usage errors.
  }
  throw new RestorePreflightError(name + " must contain a PostgreSQL URL.");
}

async function main() {
  const [, , workspace, ...options] = process.argv;
  const includeObjects = options.includes("--verify-objects");
  const cutover = options.includes("--verify-cutover");
  if (
    options.length !== Number(includeObjects) + Number(cutover) ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      workspace ?? "",
    )
  )
    throw new RestorePreflightError(
      "Usage: node scripts/workspace-restore-preflight.mjs WORKSPACE_UUID [--verify-cutover] [--verify-objects]",
    );
  const labels = cutover ? ["current", "candidate"] : ["snapshot", "current"];
  const urls = labels.map((label) =>
    databaseUrl(`RESTORE_${label.toUpperCase()}_DATABASE_URL`),
  );
  if (urls[0] === urls[1])
    throw new RestorePreflightError("Use two distinct database copies.");

  const connections = urls.map(
    (connectionString) => new pg.Client({ connectionString }),
  );
  try {
    const [first, second] = await Promise.allSettled(
      connections.map(async (connection) => {
        await connection.connect();
        return captureWorkspaceManifest(connection, workspace, {
          includeObjects,
          cutover,
        });
      }),
    );
    if (first.status === "rejected") throw first.reason;
    if (second.status === "rejected") throw second.reason;

    const compare = cutover
      ? compareCutoverManifests
      : compareWorkspaceManifests;
    const report = compare(first.value, second.value, workspace.toLowerCase());
    if (includeObjects) {
      report.objects = await verifyWorkspaceObjects(
        first.value.objects,
        second.value.objects,
        labels,
      );
      if (cutover) report.valid &&= report.objects.valid;
    }
    if (report.valid === false || report.objects?.valid === false)
      process.exitCode = 2;
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await Promise.allSettled(connections.map((connection) => connection.end()));
  }
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof RestorePreflightError
      ? error.message
      : "The recovery preflight could not complete.",
  );
  process.exitCode = 1;
}
