import pg from "pg";
import type { PoolClient } from "pg";
import {
  ForbiddenException,
  UnauthorizedException,
  HttpException,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import { desktopStandalone } from "./desktop-standalone.js";
import type { Language } from "./languages.js";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
});
pool.on("error", () =>
  console.warn("An idle PostgreSQL connection closed unexpectedly."),
);
pg.types.setTypeParser(1082, (value) => value);
export const workspaceModules = [
  "calendar",
  "chat",
  "finance",
  "meetings",
  "notes",
  "projects",
  "storage",
  "tasks",
  "warehouse",
] as const;
/** Of who has not chosen one. In the desktop app the server is their computer. */
export const defaultTimeZone = desktopStandalone
  ? Intl.DateTimeFormat().resolvedOptions().timeZone
  : "UTC";
export const chatConfigured = process.env.CHAT_SERVICE_ENABLED === "1";
export type WorkspaceModule = (typeof workspaceModules)[number];
export function isWorkspaceModule(value: string): value is WorkspaceModule {
  return workspaceModules.some((module) => module === value);
}

export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export async function transaction<T>(
  operation: (db: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  let broken: Error | undefined;
  try {
    await db.query("BEGIN");
    const value = await operation(db);
    await db.query("COMMIT");
    return value;
  } catch (error) {
    // On a lost connection the rollback fails too. The first error says why, and
    // the pool must not lend this connection again.
    await db.query("ROLLBACK").catch((lost: Error) => {
      broken = lost;
    });
    throw error;
  } finally {
    db.release(broken);
  }
}

export async function currentUser(
  db: PoolClient,
  token: string,
  recordActivity = true,
) {
  if (!token) throw new UnauthorizedException();
  const { rows } = await db.query(
    "SELECT id,name FROM active_session_user($1,$2)",
    [digest(token), recordActivity],
  );
  if (!rows[0]) throw new UnauthorizedException();
  await db.query("SELECT set_config('app.user_id',$1,true)", [rows[0].id]);
  return rows[0] as { id: string; name: string };
}

/** The language that this person chose for the interface. */
export async function readLanguage(db: PoolClient, user: string) {
  const { rows } = await db.query<{ language: Language }>(
    "SELECT language FROM profile_preferences WHERE user_id=$1",
    [user],
  );
  return rows[0]?.language ?? "en";
}

export async function inWorkspace<T>(
  token: string,
  workspace: string,
  module: "overview" | WorkspaceModule,
  action: (
    db: PoolClient,
    id: string,
    modules: Record<WorkspaceModule, boolean>,
  ) => Promise<T>,
  { changeAccess = false, recordActivity = true } = {},
) {
  return transaction(async (db) => {
    const user = await currentUser(db, token, recordActivity);
    // Authorization changes wait for earlier requests. Later requests see committed grants.
    await db.query(
      changeAccess
        ? "SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 5321))"
        : "SELECT pg_advisory_xact_lock_shared(hashtextextended($1::uuid::text, 5321))",
      [workspace],
    );
    const membership = await db.query(
      "SELECT 1 WHERE active_workspace_member($1,$2)",
      [user.id, workspace],
    );
    if (!membership.rowCount) throw new ForbiddenException();
    await db.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('TimeZone',coalesce((SELECT timezone FROM profile_preferences WHERE user_id=$2),$3),true)",
      [workspace, user.id, defaultTimeZone],
    );
    const { rows } = await db.query(
      "SELECT workspace_module_enabled($1,'projects') AS projects,workspace_module_enabled($1,'tasks') AS tasks, workspace_module_enabled($1,'calendar') AS calendar,notes_enabled($1) AS notes,storage_enabled($1) AND $2::boolean AS storage,finance_enabled($1) AS finance, meeting_enabled($1) AS meetings,chat_enabled($1) AND $3::boolean AS chat,stock_level($1) IS NOT NULL AS warehouse",
      [
        workspace,
        Boolean(
          process.env.S3_ENDPOINT &&
          process.env.S3_BUCKET &&
          process.env.S3_ACCESS_KEY_ID &&
          process.env.S3_SECRET_ACCESS_KEY &&
          process.env.CLAMAV_HOST &&
          process.env.CLAMAV_PORT,
        ),
        chatConfigured,
      ],
    );
    if (module !== "overview" && !rows[0][module])
      throw new ForbiddenException();
    if (
      changeAccess &&
      !(
        await db.query(
          "SELECT 1 FROM sessions WHERE digest=$1 AND user_id=$2 AND authenticated_at BETWEEN now()-interval '10 minutes' AND now()",
          [digest(token), user.id],
        )
      ).rowCount
    )
      throw new HttpException("Recent authentication required", 428);
    return action(db, user.id, rows[0]);
  });
}
