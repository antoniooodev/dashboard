import pg from "pg";
import type { PoolClient } from "pg";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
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
  module: "overview" | "projects" | "tasks",
  action: (
    db: PoolClient,
    id: string,
    modules: { projects: boolean; tasks: boolean },
  ) => Promise<T>,
) {
  return transaction(async (db) => {
    const user = await currentUser(db, token);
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
      "SELECT workspace_module_enabled($1,'projects') AS projects,workspace_module_enabled($1,'tasks') AS tasks",
      [workspace],
    );
    if (module !== "overview" && !rows[0][module])
      throw new ForbiddenException();
    return action(db, user.id, rows[0]);
  });
}
