import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Put,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import type { PoolClient } from "pg";
import { uuid } from "./creation.js";
import { inWorkspace } from "./database.js";
import { session } from "./identity.js";

async function audience(db: PoolClient, w: string, id: string) {
  const {
    rows: [row],
  } = await db.query(
    `SELECT coalesce(s.scope,'private') AS scope,s.project_id,s.team_id,coalesce(s.revision,0) AS revision,
    ARRAY(SELECT r.user_id FROM note_readers r WHERE (r.workspace_id,r.page_id)=(p.workspace_id,p.id) ORDER BY r.user_id) AS readers,
    ARRAY(SELECT r.user_id FROM note_readers r WHERE (r.workspace_id,r.page_id)=(p.workspace_id,p.id) AND r.can_edit ORDER BY r.user_id) AS editors
    FROM note_pages p LEFT JOIN note_sharing s ON s.workspace_id=p.workspace_id AND s.page_id=p.id
    WHERE p.workspace_id=$1 AND p.id=$2`,
    [w, id],
  );
  if (!row) throw new NotFoundException();
  return row;
}
interface Sharing {
  scope: string;
  revision: number;
  project_id?: string | null;
  team_id?: string | null;
  readers?: string[];
  editors?: string[];
}
@Controller("workspaces/:workspace/notes/:id/sharing")
export class NoteSharingController {
  @Get() get(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), w, "notes", async (db, user) => {
      const access = await audience(db, w, id);
      const { rows: people } = await db.query(
        `SELECT i.id,i.name FROM memberships m JOIN identities i ON i.id=m.user_id
        WHERE m.workspace_id=$1 AND m.active AND i.enabled AND i.id<>$2 ORDER BY i.name,i.id`,
        [w, user],
      );
      const { rows: projects } = await db.query(
        `SELECT p.id,p.name FROM projects p JOIN project_members m ON m.workspace_id=p.workspace_id AND m.project_id=p.id
        WHERE p.workspace_id=$1 AND m.user_id=$2 ORDER BY p.name,p.id`,
        [w, user],
      );
      const { rows: teams } = await db.query(
        "SELECT t.id,t.name FROM workspace_teams t JOIN workspace_team_members m ON m.workspace_id=t.workspace_id AND m.team_id=t.id WHERE t.workspace_id=$1 AND m.user_id=$2 ORDER BY t.name,t.id",
        [w, user],
      );
      return { access, people, projects, teams };
    });
  }
  @Put() save(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) w: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: Sharing,
  ) {
    if (
      !body ||
      !["private", "workspace", "team", "project", "named"].includes(
        body.scope,
      ) ||
      !Number.isSafeInteger(body.revision) ||
      body.revision < 0
    )
      throw new BadRequestException();
    const project = body.project_id ?? null,
      team = body.team_id ?? null,
      readers = body.readers ?? [];
    if (
      (body.scope === "project") !== (project !== null) ||
      (body.scope === "team") !== (team !== null) ||
      [project, team].some(
        (v) => v !== null && (typeof v !== "string" || !uuid.test(v)),
      ) ||
      !Array.isArray(readers) ||
      readers.length > 100 ||
      readers.some((v) => typeof v !== "string" || !uuid.test(v)) ||
      (body.scope === "named") !== Boolean(readers.length) ||
      (body.editors !== undefined &&
        (!Array.isArray(body.editors) ||
          body.editors.length > 100 ||
          body.editors.some((v) => typeof v !== "string" || !uuid.test(v))))
    )
      throw new BadRequestException();
    const targets = [...new Set(readers.map((v) => v.toLowerCase()))].sort();
    const requestedEditors =
      body.editors &&
      [...new Set(body.editors.map((v) => v.toLowerCase()))].sort();
    if (requestedEditors?.some((v) => !targets.includes(v)))
      throw new BadRequestException("Editors require named page access");
    return inWorkspace(
      session(req),
      w,
      "notes",
      async (db, user) => {
        const current = await audience(db, w, id);
        const editors =
          requestedEditors ??
          current.editors.filter((id: string) => targets.includes(id));
        if (
          project &&
          !(
            await db.query(
              "SELECT 1 FROM project_members WHERE workspace_id=$1 AND project_id=$2 AND user_id=$3",
              [w, project, user],
            )
          ).rowCount
        )
          throw new NotFoundException();
        if (
          team &&
          !(
            await db.query(
              "SELECT 1 FROM workspace_team_members WHERE workspace_id=$1 AND team_id=$2 AND user_id=$3",
              [w, team, user],
            )
          ).rowCount
        )
          throw new NotFoundException();
        if (
          targets.length &&
          (targets.includes(user) ||
            (
              await db.query(
                "SELECT m.user_id FROM memberships m JOIN identities i ON i.id=m.user_id WHERE m.workspace_id=$1 AND m.user_id=ANY($2::uuid[]) AND m.active AND i.enabled",
                [w, targets],
              )
            ).rowCount !== targets.length)
        )
          throw new BadRequestException();
        if (
          current.scope === body.scope &&
          current.project_id === project &&
          current.team_id === team &&
          JSON.stringify(current.readers) === JSON.stringify(targets) &&
          JSON.stringify(current.editors) === JSON.stringify(editors)
        )
          return current;
        if (current.revision !== body.revision) throw new ConflictException();
        const revision = current.revision + 1;
        await db.query(
          `INSERT INTO note_sharing(workspace_id,page_id,owner_id,scope,project_id,team_id,revision) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(workspace_id,page_id) DO UPDATE SET scope=excluded.scope,project_id=excluded.project_id,team_id=excluded.team_id,revision=excluded.revision`,
          [w, id, user, body.scope, project, team, revision],
        );
        await db.query(
          "DELETE FROM note_readers WHERE workspace_id=$1 AND page_id=$2",
          [w, id],
        );
        await db.query(
          "INSERT INTO note_readers(workspace_id,page_id,owner_id,user_id,can_edit) SELECT $1,$2,$3,reader,reader=ANY($5::uuid[]) FROM unnest($4::uuid[]) reader",
          [w, id, user, targets, editors],
        );
        await db.query(
          "INSERT INTO note_sharing_events(workspace_id,page_id,revision,actor_id,scope,project_id,team_id,readers,editors) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          [w, id, revision, user, body.scope, project, team, targets, editors],
        );
        return {
          scope: body.scope,
          project_id: project,
          team_id: team,
          readers: targets,
          editors,
          revision,
        };
      },
      { changeAccess: true },
    );
  }
}
