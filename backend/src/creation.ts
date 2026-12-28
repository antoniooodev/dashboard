import { BadRequestException, ConflictException } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { digest } from "./database.js";

export function field(body: unknown, key: string, limit: number) {
  const value =
    body && typeof body === "object" ? Reflect.get(body, key) : null;
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.trim().length > limit ||
    value.includes("\0")
  )
    throw new BadRequestException();
  return value.trim();
}
export const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// The receipt and resource share a transaction. A failed creation rolls back both.
export async function reserveCreation(
  db: PoolClient,
  workspace: string,
  user: string,
  operation:
    | "task"
    | "project"
    | "calendar_event"
    | "note"
    | "task_link"
    | "task_comment"
    | "note_comment"
    | "expense"
    | "meeting"
    | "warehouse",
  key: string | undefined,
  fields: string[],
) {
  const id = randomUUID();
  if (key === undefined) return { id, replay: false };
  if (!uuid.test(key)) throw new BadRequestException();
  const fingerprint = digest(JSON.stringify(fields));
  const args = [workspace, user, operation, key];
  const inserted = await db.query(
    "INSERT INTO create_requests(workspace_id,user_id,operation,request_id,fingerprint,resource_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
    [...args, fingerprint, id],
  );
  if (inserted.rowCount) return { id, replay: false };
  const { rows } = await db.query(
    "SELECT resource_id,fingerprint FROM create_requests WHERE workspace_id=$1 AND user_id=$2 AND operation=$3 AND request_id=$4",
    args,
  );
  if (rows[0]?.fingerprint !== fingerprint) throw new ConflictException();
  return { id: rows[0].resource_id as string, replay: true };
}
