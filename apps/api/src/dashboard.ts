import {
  BadRequestException,
  Body,
  ConflictException,
  Put,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  Query,
} from "@nestjs/common";
import type { Request } from "express";
import { reserveCreation } from "./creation.js";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";
import { directoryCountColumns } from "./member-directory.js";
import { taskFields } from "./task-fields.js";

@Controller("workspaces/:workspace")
export class DashboardController {
  @Get("overview") overview(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "overview",
      async (db, user, modules) => {
        const projects = await db.query(
          `SELECT p.id,p.name,p.category,p.color,p.lead_id IS NOT NULL AS has_lead,project_manager(p.workspace_id,p.id) AS can_manage,
        EXISTS(SELECT 1 FROM project_members pm WHERE pm.workspace_id=p.workspace_id AND pm.project_id=p.id AND pm.user_id=$2) AS joined, count(t.id)::int AS total,
        count(t.completed_at)::int AS completed FROM projects p LEFT JOIN tasks t ON
        t.workspace_id=p.workspace_id AND t.project_id=p.id AND (NOT t.shared OR t.assignee_id=$2) WHERE p.workspace_id=$1
        GROUP BY p.workspace_id,p.id ORDER BY p.name`,
          [workspace, user],
        );
        const tasks = await db.query<{
          done: boolean;
          status: string;
          due: string;
        }>(
          `SELECT id,title,project_id,due,priority,shared,completed_at IS NOT NULL AS done,version,
        CASE WHEN completed_at IS NULL THEN uncompleted_status ELSE 'done' END AS status
        FROM tasks WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) ORDER BY (completed_at IS NOT NULL),due,title,id`,
          [workspace, user],
        );
        const trend = await db.query(
          `SELECT d::date AS day,
        (SELECT count(*)::int FROM tasks WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) AND created_at>=d AND created_at<d+interval '1 day') AS opened,
        (SELECT count(*)::int FROM tasks WHERE workspace_id=$1 AND (NOT shared OR assignee_id=$2) AND completed_at>=d AND completed_at<d+interval '1 day') AS closed
        FROM generate_series(current_date-13,current_date, interval '1 day') d ORDER BY d`,
          [workspace, user],
        );
        const invitations = await db.query(
          `SELECT id,title,greatest(event_day,current_date) AS event_day,project_id,starts_at,ends_at,time_zone FROM calendar_entries
           WHERE workspace_id=$1 AND calendar_notices_enabled() AND NOT cancelled AND response='pending'
             AND (ends_at>now() OR (ends_at IS NULL AND event_day>=current_date))
           ORDER BY event_day,starts_at NULLS FIRST,title,id LIMIT 20`,
          [workspace],
        );
        const calendarUpdates = await db.query(
          `SELECT id,title,event_day,cancelled,event_version,starts_at,ends_at,time_zone FROM calendar_entries
           WHERE workspace_id=$1 AND calendar_notices_enabled() AND event_version>read_revision AND changed_by<>$2
           ORDER BY changed_at DESC,id LIMIT 20`,
          [workspace, user],
        );
        const notices = await db.query(
          `SELECT task_id AS id,title,occurred_at FROM visible_assignment_notices
            WHERE workspace_id=$1 ORDER BY occurred_at DESC LIMIT 20`,
          [workspace],
        );
        const permission = await db.query(
          `SELECT may_create_projects,can_publish_workspace_event(workspace_id) AS may_publish_calendar,
            can_read_workspace_members(workspace_id) AS may_read_members,
            can_read_workspace_membership_audit(workspace_id) AS may_read_membership_audit,
            can_read_workspace_settings_audit(workspace_id) AS may_read_settings_audit,
            can_manage_workspace_invitations(workspace_id) AS may_manage_invitations,
            can_manage_calendar_publishers(workspace_id) AS may_manage_calendar_publishers,
            can_manage_workspace_modules(workspace_id) AS may_manage_workspace_modules,
            can_manage_workspace_timezone(workspace_id) AS may_manage_workspace_timezone,
            workspace_default_timezone(workspace_id) AS workspace_timezone,
            CASE WHEN $3::boolean THEN workspace_pending_invitation_count(workspace_id,$4) END AS pending_invitations,
            now() AS snapshot_at,current_date AS due_from,current_date+6 AS due_through
           FROM memberships WHERE workspace_id=$1 AND user_id=$2`,
          [workspace, user, membershipAdminEnabled, digest(token)],
        );
        const snapshot = permission.rows[0];
        const openTasks = tasks.rows.filter(
          (task) => !task.done && task.status !== "cancelled",
        );
        const storage = modules.storage
          ? ((
              await db.query(
                `SELECT used_bytes::text AS "usedBytes",quota_bytes::text AS "quotaBytes"
                 FROM managed_attachment_usage($1)`,
                [workspace],
              )
            ).rows[0] ?? null)
          : null;
        const members = snapshot.may_read_members
          ? ((
              await db.query(
                `SELECT ${directoryCountColumns} FROM workspace_member_directory
                 WHERE workspace_id=$1 HAVING can_read_workspace_members($1)`,
                [workspace],
              )
            ).rows[0] ?? null)
          : null;
        return {
          projects: projects.rows,
          tasks: tasks.rows,
          assignments: notices.rows,
          invitations: invitations.rows,
          calendarUpdates: calendarUpdates.rows,
          trend: modules.tasks ? trend.rows : [],
          metrics: {
            snapshotAt: snapshot.snapshot_at,
            projects: modules.projects ? projects.rows.length : null,
            tasks: modules.tasks
              ? {
                  open: openTasks.length,
                  completed: tasks.rows.filter((task) => task.done).length,
                  dueSoon: openTasks.filter(
                    (task) =>
                      task.due >= snapshot.due_from &&
                      task.due <= snapshot.due_through,
                  ).length,
                  dueFrom: snapshot.due_from,
                  dueThrough: snapshot.due_through,
                }
              : null,
            storage,
            members,
            pendingInvitations: snapshot.pending_invitations,
          },
          modules,
          canCreateProject: modules.projects && snapshot.may_create_projects,
          canPublishWorkspaceEvent:
            modules.calendar && snapshot.may_publish_calendar,
          canReadMemberDirectory: snapshot.may_read_members,
          canReadMembershipAudit:
            membershipAdminEnabled && snapshot.may_read_membership_audit,
          canReadWorkspaceSettingsAudit:
            membershipAdminEnabled && snapshot.may_read_settings_audit,
          canManageInvitations:
            membershipAdminEnabled && snapshot.may_manage_invitations,
          canManageCalendarPublishers:
            membershipAdminEnabled && snapshot.may_manage_calendar_publishers,
          canManageWorkspaceModules:
            membershipAdminEnabled && snapshot.may_manage_workspace_modules,
          canManageWorkspaceTimezone:
            membershipAdminEnabled && snapshot.may_manage_workspace_timezone,
          workspaceTimezone: snapshot.workspace_timezone,
        };
      },
    );
  }

  @Post("tasks") task(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: unknown,
  ) {
    const {
      title,
      project,
      due,
      priority,
      description = "",
      startsOn = null,
      tags = [],
      checklist = [],
    } = taskFields(body);
    const fingerprint = [title, project, due, priority];
    // Keep receipts from clients that submitted the original task fields replayable.
    if (description || startsOn || tags.length || checklist.length)
      fingerprint.push(
        JSON.stringify({ description, startsOn, tags, checklist }),
      );
    return inWorkspace(session(req), workspace, "tasks", async (db, user) => {
      const { id, replay } = await reserveCreation(
        db,
        workspace,
        user,
        "task",
        req.get("idempotency-key"),
        fingerprint,
      );
      if (replay) return { id };
      const result = await db.query(
        `INSERT INTO tasks(workspace_id,owner_id,project_id,title,due,priority,id,description,starts_on,tags,checklist)
        SELECT workspace_id,$1,id,$2,$3,$4,$7,$8,$9,$10,$11 FROM projects WHERE workspace_id=$5 AND id=$6 RETURNING id`,
        [
          user,
          title,
          due,
          priority,
          workspace,
          project,
          id,
          description,
          startsOn,
          tags,
          JSON.stringify(checklist),
        ],
      );
      if (!result.rowCount) throw new NotFoundException();
      return result.rows[0];
    });
  }

  @Get("tasks/:id/history") history(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Query("before") before?: string,
  ) {
    if (
      before !== undefined &&
      (typeof before !== "string" ||
        !/^[1-9][0-9]{0,9}$/.test(before) ||
        Number(before) > 2147483647)
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const task = await db.query(
        "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!task.rowCount) throw new NotFoundException();
      const { rows } = await db.query(
        `SELECT * FROM (
           SELECT task_version AS version, 'status' AS kind, previous_status,status,changed_at,
             NULL::text AS previous_assignee,NULL::text AS assignee FROM task_status_history
           WHERE workspace_id=$1 AND task_id=$2 AND ($3::int IS NULL OR task_version<$3)
           UNION ALL
           SELECT e.version,'assignment',NULL,NULL,e.occurred_at,old_user.name,new_user.name
           FROM assignment_events e LEFT JOIN identities old_user ON old_user.id=e.previous_assignee
           LEFT JOIN identities new_user ON new_user.id=e.assignee_id
           WHERE e.workspace_id=$1 AND e.task_id=$2 AND ($3::int IS NULL OR e.version<$3)
         ) events ORDER BY version DESC LIMIT 21`,
        [workspace, id, before ?? null],
      );
      const entries = rows.slice(0, 20);
      return {
        entries,
        nextBefore: rows.length > 20 ? entries[19].version : null,
      };
    });
  }

  @Get("tasks/:id/notes") notes(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const result = await db.query(
        `SELECT coalesce(n.text,'') AS text,coalesce(n.version,0) AS version FROM tasks t
        LEFT JOIN task_notepads n ON n.workspace_id=t.workspace_id AND n.task_id=t.id AND n.author_id=app_user_id()
        WHERE t.workspace_id=$1 AND t.id=$2`,
        [workspace, id],
      );
      if (!result.rowCount) throw new NotFoundException();
      return result.rows[0];
    });
  }

  @Put("tasks/:id/notes") saveNotes(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { text?: string; version?: number },
  ) {
    if (
      typeof body?.text !== "string" ||
      body.text.length > 10000 ||
      body.text.includes("\0") ||
      typeof body.version !== "number" ||
      !Number.isSafeInteger(body.version) ||
      body.version < 0 ||
      body.version > 2147483647
    )
      throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const task = await db.query(
        "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 FOR UPDATE",
        [workspace, id],
      );
      if (!task.rowCount) throw new NotFoundException();
      const result =
        body.version === 0
          ? await db.query(
              "INSERT INTO task_notepads(workspace_id,task_id,author_id,text,version) VALUES ($1,$2,app_user_id(),$3,1) ON CONFLICT DO NOTHING RETURNING version",
              [workspace, id, body.text],
            )
          : await db.query(
              "UPDATE task_notepads SET text=$3,version=version+1 WHERE workspace_id=$1 AND task_id=$2 AND author_id=app_user_id() AND version=$4 RETURNING version",
              [workspace, id, body.text, body.version],
            );
      if (!result.rowCount) throw new ConflictException();
      return result.rows[0];
    });
  }

  @Get("tasks/:id/details") details(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
  ) {
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const {
        rows: [details],
      } = await db.query(
        "SELECT id,title,project_id,due,priority,shared,version,description,starts_on,tags,checklist FROM tasks WHERE workspace_id=$1 AND id=$2",
        [workspace, id],
      );
      if (!details) throw new NotFoundException();
      return details;
    });
  }

  @Put("tasks/:id/details") edit(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { version?: number },
  ) {
    const {
      title,
      project,
      due,
      priority,
      description,
      startsOn,
      tags,
      checklist,
    } = taskFields(body);
    if (!Number.isSafeInteger(body.version)) throw new BadRequestException();
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      if (
        !(
          await db.query(
            "SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2",
            [workspace, project],
          )
        ).rowCount
      )
        throw new NotFoundException();
      const result = await db
        .query(
          `UPDATE tasks SET title=$3,project_id=$4,due=$5,priority=$6,version=version+1,
          description=coalesce($8,description),starts_on=CASE WHEN $9 THEN $10 ELSE starts_on END,
          tags=coalesce($11,tags),checklist=coalesce($12,checklist)
        WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id())
          AND version=$7 AND (NOT shared OR project_id=$4) RETURNING version`,
          [
            workspace,
            id,
            title,
            project,
            due,
            priority,
            body.version,
            description,
            startsOn !== undefined,
            startsOn,
            tags,
            checklist === undefined ? null : JSON.stringify(checklist),
          ],
        )
        .catch((cause: unknown) => {
          if (
            cause &&
            typeof cause === "object" &&
            "constraint" in cause &&
            cause.constraint === "task_start_before_due"
          )
            throw new BadRequestException(
              "Task start date is after the due date",
            );
          throw cause;
        });
      if (result.rowCount) return result.rows[0];
      if (
        (
          await db.query(
            "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id())",
            [workspace, id],
          )
        ).rowCount
      )
        throw new ConflictException();
      throw new NotFoundException();
    });
  }

  @Patch("tasks/:id") change(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: { done?: boolean; status?: string; version?: number },
  ) {
    if (
      typeof body?.version !== "number" ||
      !Number.isInteger(body.version) ||
      body.version < 1 ||
      body.version > 2147483647
    )
      throw new BadRequestException();
    // The original v1 completion command remains available to existing clients.
    let status = body.status;
    if (status === undefined) {
      if (typeof body.done !== "boolean") throw new BadRequestException();
      status = body.done ? "done" : "todo";
    } else if (
      body.done !== undefined ||
      ![
        "backlog",
        "todo",
        "in_progress",
        "in_review",
        "done",
        "cancelled",
      ].includes(status)
    ) {
      throw new BadRequestException();
    }
    return inWorkspace(session(req), workspace, "tasks", async (db) => {
      const result = await db.query(
        `UPDATE tasks SET completed_at=CASE WHEN $3::text='done' THEN coalesce(completed_at,now()) END,
        uncompleted_status=CASE WHEN $3='done' THEN 'todo'
          WHEN $5::boolean AND completed_at IS NULL AND uncompleted_status <> 'cancelled' THEN uncompleted_status
          ELSE $3 END,
        version=version+1 WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id()) AND version=$4 RETURNING version`,
        [workspace, id, status, body.version, body.done === false],
      );
      if (result.rowCount) return result.rows[0];
      if (
        (
          await db.query(
            "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id())",
            [workspace, id],
          )
        ).rowCount
      )
        throw new ConflictException();
      throw new NotFoundException();
    });
  }
}
