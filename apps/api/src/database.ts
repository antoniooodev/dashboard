import pg from "pg";
import type { PoolClient } from "pg";
import {
  ForbiddenException,
  UnauthorizedException,
  HttpException,
} from "@nestjs/common";
import { createHash } from "node:crypto";

export const pool = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
});
pg.types.setTypeParser(1082, (value) => value);
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export async function transaction<T>(
  operation: (db: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN");
    const value = await operation(db);
    await db.query("COMMIT");
    return value;
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  } finally {
    db.release();
  }
}

export async function currentUser(db: PoolClient, token: string) {
  if (!token) throw new UnauthorizedException();
  const { rows } = await db.query(
    "SELECT id,name FROM active_session_user($1)",
    [digest(token)],
  );
  if (!rows[0]) throw new UnauthorizedException();
  await db.query("SELECT set_config('app.user_id',$1,true)", [rows[0].id]);
  return rows[0] as { id: string; name: string };
}

export async function inWorkspace<T>(
  token: string,
  workspace: string,
  module: "overview" | "projects" | "tasks" | "calendar",
  action: (
    db: PoolClient,
    id: string,
    modules: { projects: boolean; tasks: boolean; calendar: boolean },
  ) => Promise<T>,
  changeAccess = false,
) {
  return transaction(async (db) => {
    const user = await currentUser(db, token);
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
      "SELECT set_config('app.workspace_id',$1,true),set_config('TimeZone',coalesce((SELECT timezone FROM profile_preferences WHERE user_id=$2),'UTC'),true)",
      [workspace, user.id],
    );
    const { rows } = await db.query(
      "SELECT workspace_module_enabled($1,'projects') AS projects,workspace_module_enabled($1,'tasks') AS tasks, workspace_module_enabled($1,'calendar') AS calendar",
      [workspace],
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
