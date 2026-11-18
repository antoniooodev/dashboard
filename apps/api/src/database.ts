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
    "SELECT i.id,i.name FROM sessions s JOIN identities i ON i.id=s.user_id WHERE s.digest=$1 AND s.expires_at>now() AND i.enabled FOR SHARE OF i,s",
    [digest(token)],
  );
  if (!rows[0]) throw new UnauthorizedException();
  return rows[0] as { id: string; name: string };
}

export async function inWorkspace<T>(
  token: string,
  workspace: string,
  action: (db: PoolClient, id: string) => Promise<T>,
) {
  return transaction(async (db) => {
    const user = await currentUser(db, token);
    const membership = await db.query(
      "SELECT 1 FROM memberships m JOIN workspaces w ON w.id=m.workspace_id WHERE m.user_id=$1 AND w.id=$2 AND m.active AND w.active FOR SHARE OF m,w",
      [user.id, workspace],
    );
    if (!membership.rowCount) throw new ForbiddenException();
    await db.query(
      "SELECT set_config('app.workspace_id',$1,true),set_config('app.user_id',$2,true)",
      [workspace, user.id],
    );
    return action(db, user.id);
  });
}
