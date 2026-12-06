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
  let report;
  try {
    const handle = await open(file, "r");
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > reportLimit)
        throw new Error("Invalid report file");
      report = JSON.parse(await handle.readFile("utf8"));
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
  return { outcome: passed ? "passed" : "failed", objectsChecked };
}

async function main() {
  const [command, workspace, run, first, second, point, extra] =
    process.argv.slice(2);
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
        "       workspace-recovery-status.mjs preflight WORKSPACE_UUID RUN_UUID OCCURRED_AT CUTOVER_JSON [BACKUP_POINT_AT]",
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

  const { outcome, objectsChecked } = backup
    ? { outcome: first, objectsChecked: null }
    : await preflightResult(second, workspace);
  const db = new pg.Client({
    connectionString: databaseUrl(),
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
  });
  try {
    await db.connect();
    await db.query(
      "SELECT record_platform_recovery_event($1::uuid,$2::uuid,$3::text,$4::text,$5::timestamptz,$6::timestamptz,$7::boolean)",
      [
        workspace,
        run,
        backup ? "backup_finished" : "restore_preflight",
        outcome,
        occurredAt,
        backupPointAt,
        objectsChecked,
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
