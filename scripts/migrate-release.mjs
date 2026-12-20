import { readFile, readdir } from "node:fs/promises";
import pg from "pg";

if (process.argv.includes("--help")) {
  console.log(
    "Apply Core migrations with MIGRATIONS_DATABASE_URL using the provisioned migration owner. The database must already have the restricted dashboard_runtime role.",
  );
  process.exit(0);
}
if (!process.env.MIGRATIONS_DATABASE_URL) {
  throw new Error("Configure the separate MIGRATIONS_DATABASE_URL.");
}

const directory = new URL("../apps/api/migrations/", import.meta.url);
const migrations = (await readdir(directory))
  .filter((name) => /^\d{3}_[a-z_]+\.sql$/.test(name))
  .sort();
const db = new pg.Client({
  connectionString: process.env.MIGRATIONS_DATABASE_URL,
});
let migration;
try {
  await db.connect();
  await db.query("BEGIN");
  await db.query("SET LOCAL search_path TO public");
  // Serialize release migrations against the same database.
  await db.query(
    "SELECT pg_advisory_xact_lock(hashtext('forma-core-migrations-v1'))",
  );
  const {
    rows: [state],
  } = await db.query(`SELECT
    current_user <> 'dashboard_runtime' AS migration_owner,
    EXISTS (SELECT 1 FROM pg_roles WHERE rolname='dashboard_runtime' AND NOT rolsuper AND NOT rolbypassrls) AS runtime_exists,
    to_regclass('public.identities') IS NOT NULL AS initialized,
    to_regclass('public.schema_migrations') IS NOT NULL AS ledger_exists`);
  if (!state.migration_owner || !state.runtime_exists) {
    throw new Error(
      "Provision the migration owner and restricted dashboard_runtime role first.",
    );
  }
  if (state.initialized && !state.ledger_exists) {
    throw new Error(
      "Reconcile the existing schema with its migration history before upgrading.",
    );
  }
  await db.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const { rows } = await db.query(
    "SELECT name FROM public.schema_migrations ORDER BY name",
  );
  const applied = rows.map(({ name }) => name);
  if (
    applied.some((name, index) => name !== migrations[index]) ||
    state.initialized !== applied.includes(migrations[0])
  ) {
    throw new Error("The migration history does not match this release.");
  }
  for (const name of migrations.slice(applied.length)) {
    migration = name;
    await db.query(await readFile(new URL(name, directory), "utf8"));
    await db.query("INSERT INTO public.schema_migrations(name) VALUES($1)", [
      name,
    ]);
  }
  await db.query("COMMIT");
  console.log(
    `Core schema is current (${migrations.length} migrations, ${migrations.length - applied.length} applied).`,
  );
} catch (error) {
  await db.query("ROLLBACK").catch(() => {});
  // Database connection details and SQL error payloads can contain secrets.
  console.error(
    migration
      ? `Migration ${migration} failed (${error.code ?? "unknown error"}).`
      : error.code
        ? `Migration connection or setup failed (${error.code}).`
        : error.message,
  );
  process.exitCode = 1;
} finally {
  await db.end().catch(() => {});
}
