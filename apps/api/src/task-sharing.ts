import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from "@nestjs/common";
import type { PoolClient } from "pg";

export async function requireTaskProjectMembership(
  db: PoolClient,
  workspace: string,
  project: string,
  user: string,
) {
  const { rows } = await db.query<{ joined: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM project_members m
       WHERE m.workspace_id=p.workspace_id AND m.project_id=p.id AND m.user_id=$3
     ) AS joined FROM projects p WHERE p.workspace_id=$1 AND p.id=$2`,
    [workspace, project, user],
  );
  if (!rows[0]) throw new NotFoundException();
  if (!rows[0].joined) throw new ForbiddenException();
}

export async function shareTaskWithProject(
  db: PoolClient,
  workspace: string,
  task: string,
  user: string,
  version: number,
) {
  const { rows } = await db.query<{ version: number }>(
    `UPDATE tasks SET shared=true,assignee_id=$3
     WHERE workspace_id=$1 AND id=$2 AND owner_id=$3 AND version=$4 AND NOT shared
     RETURNING version`,
    [workspace, task, user, version],
  );
  if (!rows[0]) throw new ConflictException();
  return rows[0];
}
