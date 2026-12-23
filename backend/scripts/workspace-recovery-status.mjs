import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { Temporal } from "@js-temporal/polyfill";
import pg from "pg";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const utcTimestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/;
const reportLimit = 1024 * 1024;

class InputError extends Error {}

function time(value, label) {
  try {
    if (!utcTimestamp.test(value)) throw new Error("Expected a UTC timestamp");
    return Temporal.Instant.from(value).toString();
  } catch {
    throw new InputError(label + " must be an ISO 8601 UTC timestamp.");
  }
}

function databaseUrl() {
  try {
    const url = new URL(process.env.RECOVERY_REPORT_DATABASE_URL);
    if (["postgres:", "postgresql:"].includes(url.protocol) && url.hostname)
      return url.href;
  } catch {
    // Connection parameters are kept out of usage errors.
  }
  throw new InputError("Configure the dedicated recovery reporting login.");
}

async function preflightResult(file, workspace) {
  let report, digest;
  try {
    const handle = await open(file, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > reportLimit)
        throw new Error("Invalid report file");
      const raw = await handle.readFile();
      if (raw.length > reportLimit) throw new Error("Invalid report file");
      report = JSON.parse(raw.toString("utf8"));
      digest = createHash("sha256").update(raw).digest("hex");
    } finally {
      await handle.close();
    }
  } catch {
    throw new InputError("Provide a readable recovery cutover JSON report.");
  }
  if (
    report?.workspace !== workspace.toLowerCase() ||
    !Number.isSafeInteger(report.outsideTablesChecked) ||
    report.outsideTablesChecked < 1 ||
    !Number.isSafeInteger(report.protectedTablesChecked) ||
    report.protectedTablesChecked < 1 ||
    !Array.isArray(report.outsideChanges) ||
    !Array.isArray(report.protectedChanges) ||
    (report.objects !== undefined && typeof report.objects?.valid !== "boolean")
  )
    throw new InputError(
      "The report must be a cutover result for this workspace.",
    );

  const objectsChecked = report.objects !== undefined;
  const passed =
    report.outsideChanges.length === 0 &&
    report.protectedChanges.length === 0 &&
    (!objectsChecked || report.objects.valid);
  if (report.valid !== passed)
    throw new InputError("The cutover report contains inconsistent results.");
  return { outcome: passed ? "passed" : "failed", objectsChecked, digest };
}

async function processOperation(db, command, workspace, operation, file) {
  if (command === "export") {
    if (!file)
      throw new InputError("Provide a destination for the workspace export.");
    await db.query("BEGIN");
    try {
      const {
        rows: [exported],
      } = await db.query(
        "SELECT * FROM generate_workspace_operational_export($1,$2)",
        [workspace, operation],
      );
      const handle = await open(file, "wx", 0o600);
      try {
        await handle.writeFile(exported.document, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await db.query("SELECT complete_workspace_operation($1,$2,true,$3)", [
        workspace,
        operation,
        exported.digest,
      ]);
      await db.query("COMMIT");
      console.log("Workspace export recorded. SHA-256 " + exported.digest);
    } catch (error) {
      await db.query("ROLLBACK");
      if (error.code === "EEXIST")
        throw new InputError("The export destination already exists.");
      throw error;
    }
    return;
  }
  if (command === "authorize-restore" || command === "complete-restore") {
    if (!file)
      throw new InputError("Provide the approved recovery cutover report.");
    const { digest, objectsChecked, outcome } = await preflightResult(
      file,
      workspace,
    );
    if (!objectsChecked || outcome !== "passed")
      throw new InputError(
        "A passing recovery report covering the database and attachments is required.",
      );
    if (command === "authorize-restore") {
      await db.query("SELECT authorize_workspace_restore($1,$2,$3)", [
        workspace,
        operation,
        digest,
      ]);
      console.log("Restore authorized for the approved cutover report.");
      return;
    }
    await db.query("SELECT complete_workspace_operation($1,$2,true,$3)", [
      workspace,
      operation,
      digest,
    ]);
  } else {
    if (file) throw new InputError("Unexpected argument.");
    await db.query("SELECT complete_workspace_operation($1,$2,$3,NULL)", [
      workspace,
      operation,
      command === "archive",
    ]);
  }
  console.log("Workspace operation outcome recorded.");
}

async function main() {
  const [command, workspace, run, first, second, point, extra] =
    process.argv.slice(2);
  if (
    [
      "export",
      "authorize-restore",
      "complete-restore",
      "archive",
      "fail",
    ].includes(command)
  ) {
    if (
      !uuid.test(workspace ?? "") ||
      !uuid.test(run ?? "") ||
      second !== undefined
    )
      throw new InputError(
        "Provide the workspace UUID, operation UUID and any required file.",
      );
    const db = new pg.Client({
      connectionString: databaseUrl(),
      connectionTimeoutMillis: 5000,
      query_timeout: 30000,
    });
    try {
      await db.connect();
      return await processOperation(db, command, workspace, run, first);
    } finally {
      await db.end();
    }
  }
  if (
    !["backup", "preflight"].includes(command) ||
    !uuid.test(workspace ?? "") ||
    !uuid.test(run ?? "") ||
    !first ||
    !second ||
    extra !== undefined
  )
    throw new InputError(
      "Usage: workspace-recovery-status.mjs backup WORKSPACE_UUID RUN_UUID OUTCOME OCCURRED_AT [BACKUP_POINT_AT]\n" +
        "       workspace-recovery-status.mjs preflight WORKSPACE_UUID RUN_UUID OCCURRED_AT CUTOVER_JSON [BACKUP_POINT_AT]\n" +
        "       workspace-recovery-status.mjs export|authorize-restore|complete-restore WORKSPACE_UUID OPERATION_UUID FILE\n" +
        "       workspace-recovery-status.mjs archive|fail WORKSPACE_UUID OPERATION_UUID",
    );
  const backup = command === "backup";
  const occurredAt = time(backup ? second : first, "OCCURRED_AT");
  const backupPointAt =
    point === undefined ? null : time(point, "BACKUP_POINT_AT");
  if (
    backup &&
    (!["passed", "failed"].includes(first) ||
      (first === "passed" && !backupPointAt))
  )
    throw new InputError(
      "A backup outcome must be passed or failed. A passed backup needs its recovery point.",
    );

  const { outcome, objectsChecked, digest } = backup
    ? { outcome: first, objectsChecked: null, digest: null }
    : await preflightResult(second, workspace);
  const db = new pg.Client({
    connectionString: databaseUrl(),
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  try {
    await db.connect();
    await db.query(
      backup
        ? "SELECT record_platform_recovery_event($1,$2,'backup_finished',$3,$4,$5,NULL)"
        : "SELECT register_workspace_restore_evidence($1,$2,$3,$4,$5,$6,$7)",
      [
        workspace,
        run,
        outcome,
        occurredAt,
        backupPointAt,
        ...(backup ? [] : [objectsChecked, digest]),
      ],
    );
  } finally {
    await db.end();
  }
  console.log("Recovery status recorded.");
}

try {
  await main();
} catch (error) {
  console.error(
    error instanceof InputError
      ? error.message
      : "The recovery status could not be recorded. Check the reporting grant, timestamps and run identifier.",
  );
  process.exitCode = 1;
}
