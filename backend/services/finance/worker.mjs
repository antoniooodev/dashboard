import pg from "pg";
import { runWorker } from "../worker-runtime.mjs";

const {
  FINANCE_WORKER_DATABASE_URL,
  FINANCE_WORKER_INTERVAL_MS = "30000",
  FINANCE_WORKER_HEALTH_PORT = "4323",
} = process.env;
const interval = Number(FINANCE_WORKER_INTERVAL_MS);
if (
  !FINANCE_WORKER_DATABASE_URL ||
  !Number.isSafeInteger(interval) ||
  interval < 1000 ||
  interval > 2147483647
)
  throw new Error(
    "Configure the Finance processor login and polling interval.",
  );

const database = new pg.Pool({
  connectionString: FINANCE_WORKER_DATABASE_URL,
  max: 1,
  connectionTimeoutMillis: 2500,
  statement_timeout: 15000,
});
database.on("error", () =>
  console.warn("Finance processor database unavailable"),
);
const {
  rows: [account],
} = await database.query(`
  SELECT NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)
    AND NOT pg_has_role(current_user,'dashboard_runtime','MEMBER')
    AND pg_has_role(current_user,'dashboard_finance_processor','USAGE')
    AND NOT has_table_privilege(current_user,'public.expense_drafts','SELECT,INSERT,UPDATE,DELETE')
    AND NOT has_table_privilege(current_user,'public.finance_recurring_expenses','SELECT,INSERT,UPDATE,DELETE') AS allowed
  FROM pg_catalog.pg_roles WHERE rolname=current_user`);
if (!account?.allowed) {
  await database.end();
  throw new Error("A restricted Finance processor login is required.");
}

let after = null;
await runWorker({
  name: "Finance processor",
  port: Number(FINANCE_WORKER_HEALTH_PORT),
  async close() {
    await database.end();
  },
  async cycle() {
    const {
      rows: [{ workspace }],
    } = await database.query(
      "SELECT select_finance_recurring_workspace($1) AS workspace",
      [after],
    );
    const wrapped = after !== null && workspace === null;
    after = workspace;
    if (workspace)
      await database.query("SELECT process_finance_recurring_expenses($1)", [
        workspace,
      ]);
    return workspace || wrapped ? 0 : interval;
  },
});
