import {
  BadRequestException,
  Body,
  ConflictException,
  Put,
  Controller,
  Get,
  HttpException,
  ForbiddenException,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Req,
  StreamableFile,
  Query,
  UnprocessableEntityException,
} from "@nestjs/common";
import type { Request } from "express";
import { Temporal } from "@js-temporal/polyfill";
import { randomUUID } from "node:crypto";
import { reserveCreation, uuid } from "./creation.js";
import { expectedVersion } from "./calendar.js";
import { digest, inWorkspace } from "./database.js";
import { membershipAdminEnabled, session } from "./identity.js";
import { directoryCountColumns } from "./member-directory.js";
import { meetingError } from "./meetings.js";
import { meetingsConfigured } from "./meeting-media.js";
import { civilDay, taskFields } from "./task-fields.js";
import { setTaskParent } from "./task-relationships.js";
import { expandCalendarSeries, recurrenceRule } from "./calendar-recurrence.js";
import {
  requireTaskProjectMembership,
  shareTaskWithProject,
} from "./task-sharing.js";

const defaultWidgets = ["activity", "events", "tasks", "deadlines", "projects"];
/** The cards of the numbers page. */
const numbersCards = [
  "states",
  "load",
  "progress",
  "rhythm",
  "spending",
  "time",
  "space",
  "stock",
  "people",
];

function validWidgets(
  widgets: unknown,
  known = defaultWidgets,
): widgets is string[] {
  return (
    Array.isArray(widgets) &&
    widgets.length <= known.length &&
    widgets.every((widget) => known.includes(widget)) &&
    new Set(widgets).size === widgets.length
  );
}

const projectTemplateQuery = `SELECT coalesce(t.revision,0) AS revision,t.widgets,
  project_manager(p.workspace_id,p.project_id) AS can_publish
  FROM project_members p LEFT JOIN LATERAL (
    SELECT t.revision,t.widgets FROM project_dashboard_templates t
    WHERE (t.workspace_id,t.project_id)=(p.workspace_id,p.project_id)
    ORDER BY t.revision DESC LIMIT 1
  ) t ON true WHERE (p.workspace_id,p.project_id,p.user_id)=($1,$2,$3)`;

@Controller("workspaces/:workspace")
export class DashboardController {
  @Get("branding/logo") workspaceLogo(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
  ) {
    return inWorkspace(session(req), workspace, "overview", async (db) => {
      const {
        rows: [{ bytes }],
      } = await db.query<{ bytes: Buffer | null }>(
        "SELECT workspace_logo($1) AS bytes",
        [workspace],
      );
      if (!bytes) throw new NotFoundException();
      return new StreamableFile(bytes, {
        type: "image/png",
        length: bytes.length,
      });
    });
  }

  @Put("overview/layout") saveLayout(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Body() body: { widgets?: unknown; revision?: unknown } | null,
  ) {
    const widgets = body?.widgets;
    const revision = body?.revision;
    if (
      !(validWidgets(widgets) || validWidgets(widgets, numbersCards)) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647
    )
      throw new BadRequestException("Invalid dashboard layout");

    return inWorkspace(
      session(req),
      workspace,
      "overview",
      async (db, user) => {
        const {
          rows: [saved],
        } =
          revision === 0
            ? await db.query(
                `INSERT INTO dashboard_layouts(workspace_id,user_id,widgets) VALUES($1,$2,$3)
            ON CONFLICT DO NOTHING RETURNING widgets,revision`,
                [workspace, user, widgets],
              )
            : await db.query(
                `UPDATE dashboard_layouts SET widgets=$3,revision=revision+1
            WHERE workspace_id=$1 AND user_id=$2 AND revision=$4 AND widgets<>$3 RETURNING widgets,revision`,
                [workspace, user, widgets, revision],
              );
        if (saved) return saved;
        const {
          rows: [current],
        } = await db.query(
          "SELECT widgets,revision FROM dashboard_layouts WHERE workspace_id=$1 AND user_id=$2 AND widgets=$3",
          [workspace, user, widgets],
        );
        if (!current) throw new ConflictException("Dashboard layout changed");
        return current;
      },
    );
  }

  @Get("projects/:project/overview-template") projectTemplate(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
  ) {
    return inWorkspace(
      session(req),
      workspace,
      "projects",
      async (db, actor) => {
        const {
          rows: [current],
        } = await db.query(projectTemplateQuery, [workspace, project, actor]);
        if (!current) throw new NotFoundException();
        return current;
      },
    );
  }

  @Put("projects/:project/overview-template") publishProjectTemplate(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Param("project", ParseUUIDPipe) project: string,
    @Body() body: { widgets?: unknown; revision?: unknown } | null,
  ) {
    const widgets = body?.widgets;
    const revision = body?.revision;
    if (
      (widgets !== null && !validWidgets(widgets)) ||
      typeof revision !== "number" ||
      !Number.isInteger(revision) ||
      revision < 0 ||
      revision >= 2147483647
    )
      throw new BadRequestException("Invalid project dashboard template");
    const token = session(req);
    return inWorkspace(
      token,
      workspace,
      "projects",
      async (db) => {
        try {
          const {
            rows: [saved],
          } = await db.query(
            "SELECT publish_project_dashboard_template($1,$2,$3,$4,$5) AS result",
            [workspace, project, digest(token), revision, widgets],
          );
          return saved.result;
        } catch (reason) {
          if (reason instanceof Error && "code" in reason) {
            if (reason.code === "PT404") throw new NotFoundException();
            if (reason.code === "42501") throw new ForbiddenException();
            if (reason.code === "PT409")
              throw new ConflictException("Project dashboard template changed");
            if (reason.code === "PT428")
              throw new HttpException(
                "Recent multifactor authentication required",
                428,
              );
          }
          throw reason;
        }
      },
      { changeAccess: true },
    );
  }

  @Get("overview/reports") report(
    @Req() req: Request,
    @Param("workspace", ParseUUIDPipe) workspace: string,
    @Query("from") fromInput: unknown,
    @Query("through") throughInput: unknown,
    @Query("project", new ParseUUIDPipe({ optional: true })) project?: string,
    @Query("team", new ParseUUIDPipe({ optional: true })) team?: string,
    @Query("group") group?: unknown,
  ) {
    const from = Temporal.PlainDate.from(civilDay(fromInput));
    const through = Temporal.PlainDate.from(civilDay(throughInput));
    const interval = from.until(through).days;
    if (interval < 0 || interval >= 366)
      throw new BadRequestException("Invalid report interval");
    if (group !== undefined && group !== "day")
      throw new BadRequestException("Invalid report grouping");
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db, _user, modules) => {
        if (!modules.projects) throw new ForbiddenException();
        if (
          project &&
          !(
            await db.query(
              "SELECT 1 FROM projects WHERE workspace_id=$1 AND id=$2",
              [workspace, project],
            )
          ).rowCount
        )
          throw new NotFoundException();
        if (
          team &&
          !(
            await db.query(
              "SELECT 1 FROM workspace_teams WHERE workspace_id=$1 AND id=$2",
              [workspace, team],
            )
          ).rowCount
        )
          throw new NotFoundException();
        const {
          rows: [totals],
        } = await db.query(
          `WITH scoped AS MATERIALIZED (
             SELECT t.created_at::date AS created_on,t.completed_at::date AS completed_on,t.due,t.estimated_minutes
             FROM tasks t JOIN projects p ON (p.workspace_id,p.id)=(t.workspace_id,t.project_id)
             WHERE t.workspace_id=$1 AND ($2::uuid IS NULL OR p.id=$2) AND ($3::uuid IS NULL OR p.workspace_team_id=$3)
               AND (t.created_at >= $4::date AND t.created_at < $5::date+1
                 OR t.completed_at >= $4::date AND t.completed_at < $5::date+1 OR t.due BETWEEN $4::date AND $5::date)
           ), daily_activity AS (
             SELECT created_on AS day,1 AS created,0 AS completed,0 AS scheduled,0 AS estimated_minutes FROM scoped
             WHERE $6::boolean AND created_on BETWEEN $4::date AND $5::date
             UNION ALL
             SELECT completed_on,0,1,0,0 FROM scoped WHERE $6::boolean AND completed_on BETWEEN $4::date AND $5::date
             UNION ALL
             SELECT due,0,0,1,coalesce(estimated_minutes,0) FROM scoped WHERE $6::boolean AND due BETWEEN $4::date AND $5::date
           ), daily_totals AS (
             SELECT day,sum(created) AS created,sum(completed) AS completed,sum(scheduled) AS scheduled,
               sum(estimated_minutes) AS estimated_minutes FROM daily_activity GROUP BY day
           ), days AS (
             SELECT $4::date+offset_days AS day,coalesce(t.created,0) AS created,coalesce(t.completed,0) AS completed,
               coalesce(t.scheduled,0) AS scheduled,coalesce(t.estimated_minutes,0)::text AS estimated_minutes
             FROM generate_series(0,$5::date-$4::date) offset_days
             LEFT JOIN daily_totals t ON t.day=$4::date+offset_days WHERE $6::boolean
           )
           SELECT count(*) FILTER(WHERE created_on BETWEEN $4::date AND $5::date)::int AS created,
             count(*) FILTER(WHERE completed_on BETWEEN $4::date AND $5::date)::int AS completed,
             count(*) FILTER(WHERE due BETWEEN $4::date AND $5::date)::int AS scheduled,
             coalesce(sum(estimated_minutes) FILTER(WHERE due BETWEEN $4::date AND $5::date),0)::text AS estimated_minutes,
             (SELECT jsonb_agg(to_jsonb(days) ORDER BY day) FROM days) AS daily
           FROM scoped`,
          [
            workspace,
            project ?? null,
            team ?? null,
            from.toString(),
            through.toString(),
            group === "day",
          ],
        );
        const { daily, ...summary } = totals;
        return group === "day" ? { ...summary, daily } : summary;
      },
    );
  }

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
          `SELECT p.id,p.name,p.category,p.color,p.shape,p.lead_id IS NOT NULL AS has_lead,project_manager(p.workspace_id,p.id) AS can_manage,
        EXISTS(SELECT 1 FROM project_members pm WHERE pm.workspace_id=p.workspace_id AND pm.project_id=p.id AND pm.user_id=$2) AS joined,
        count(t.id) FILTER (WHERE NOT t.shared OR t.assignee_id=$2)::int AS total,
        count(t.completed_at) FILTER (WHERE NOT t.shared OR t.assignee_id=$2)::int AS completed,
        p.code,p.status,p.starts_on,p.ends_on,
        CASE WHEN team.id IS NOT NULL THEN json_build_object('id',team.id,'name',team.name) END AS workspace_team,
        CASE WHEN $3::boolean THEN json_build_object(
          'total',count(t.id) FILTER (WHERE t.completed_at IS NOT NULL OR t.uncompleted_status<>'cancelled'),
          'completed',count(t.completed_at)
        ) END AS visible_progress
        FROM projects p
        LEFT JOIN tasks t ON $3::boolean AND t.workspace_id=p.workspace_id AND t.project_id=p.id
        LEFT JOIN workspace_teams team ON team.workspace_id=p.workspace_id AND team.id=p.workspace_team_id
        WHERE p.workspace_id=$1
        GROUP BY p.workspace_id,p.id,team.id,team.name ORDER BY p.name,p.id`,
          [workspace, user, modules.tasks],
        );
        const tasks = await db.query<{
          done: boolean;
          status: string;
          due: string;
          milestone: boolean;
          starts_on: string | null;
          estimated_minutes: number | null;
        }>(
          `SELECT id,title,project_id,due,priority,shared,completed_at IS NOT NULL AS done,version,milestone,starts_on,estimated_minutes,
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
          `SELECT id,title,CASE WHEN starts_at IS NULL THEN event_day ELSE greatest(event_day,current_date) END AS event_day,
                  last_day,project_id,starts_at,ends_at,time_zone FROM calendar_entries
           WHERE workspace_id=$1 AND calendar_notices_enabled() AND NOT cancelled AND response='pending'
             AND (ends_at>now() OR (ends_at IS NULL AND last_day>=current_date))
           ORDER BY greatest(calendar_entries.event_day,current_date),starts_at NULLS FIRST,title,id LIMIT 20`,
          [workspace],
        );
        const calendarUpdates = await db.query(
          `SELECT id,title,event_day,last_day,cancelled,event_version,starts_at,ends_at,time_zone FROM calendar_entries
           WHERE workspace_id=$1 AND calendar_notices_enabled() AND event_version>read_revision
             AND event_version>invited_revision AND changed_by<>$2
           ORDER BY changed_at DESC,id LIMIT 20`,
          [workspace, user],
        );
        const upcomingEvents = modules.calendar
          ? (
              await db.query(
                `SELECT id,title,event_day,last_day,project_id,visibility,starts_at,ends_at,time_zone,meeting_id
                 FROM calendar_entries WHERE workspace_id=$1 AND NOT cancelled
                   AND response IS DISTINCT FROM 'declined' AND event_day<=current_date+6
                   AND last_day>=current_date AND (ends_at IS NULL OR ends_at>now())
                 ORDER BY greatest(event_day,current_date),starts_at NULLS FIRST,title,id LIMIT 5`,
                [workspace],
              )
            ).rows
          : [];
        const notices = await db.query(
          `SELECT task_id AS id,title,occurred_at FROM visible_assignment_notices
            WHERE workspace_id=$1 ORDER BY occurred_at DESC LIMIT 20`,
          [workspace],
        );
        const permission = await db.query(
          `SELECT may_create_projects,stock_level(workspace_id) AS stock_level,can_publish_workspace_event(workspace_id) AS may_publish_calendar,
            can_read_workspace_members(workspace_id) AS may_read_members,
            can_read_workspace_membership_audit(workspace_id) AS may_read_membership_audit,
            can_read_workspace_settings_audit(workspace_id) AS may_read_settings_audit,
            can_manage_workspace_invitations(workspace_id) AS may_manage_invitations,
            manages_workspace_teams(workspace_id) AS may_manage_teams,
            can_manage_calendar_publishers(workspace_id) AS may_manage_calendar_publishers,
            can_manage_workspace_modules(workspace_id) AS may_manage_workspace_modules,
            can_manage_workspace_timezone(workspace_id) AS may_manage_workspace_timezone,
            workspace_default_timezone(workspace_id) AS workspace_timezone,
            workspace_branding(workspace_id) AS branding,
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
        const meetingsAvailable = meetingsConfigured && modules.meetings;
        const canScheduleMeeting =
          meetingsAvailable &&
          (projects.rows.some((project) => project.can_manage) ||
            (snapshot.may_publish_calendar && snapshot.may_read_members));
        const { meetings: _meetings, chat, ...existingModules } = modules;
        const {
          rows: [layout],
        } = await db.query(
          "SELECT widgets,revision FROM dashboard_layouts WHERE workspace_id=$1 AND user_id=$2",
          [workspace, user],
        );
        const workflow = modules.tasks
          ? (
              await db.query(
                `SELECT coalesce(w.revision,0) AS revision,
                   coalesce(w.blocked_transitions,ARRAY[]::text[]) AS blocked_transitions,
                   can_publish_workspace_templates($1,'tasks') AS can_manage
                 FROM (SELECT 1) defaults LEFT JOIN LATERAL (
                   SELECT revision,blocked_transitions FROM task_workflow_revisions
                   WHERE workspace_id=$1 ORDER BY revision DESC LIMIT 1
                 ) w ON true`,
                [workspace],
              )
            ).rows[0]
          : null;
        return {
          layout: layout ?? { widgets: defaultWidgets, revision: 0 },
          ...(snapshot.branding && { branding: snapshot.branding }),
          ...(workflow && { taskWorkflow: workflow }),
          ...(meetingsAvailable && { meetingsAvailable }),
          ...(canScheduleMeeting && { canScheduleMeeting }),
          projects: projects.rows,
          tasks: tasks.rows.map(
            ({ milestone, starts_on, estimated_minutes, ...task }) => ({
              ...task,
              ...(milestone && { milestone }),
              ...(starts_on && { starts_on }),
              ...(estimated_minutes !== null && { estimated_minutes }),
            }),
          ),
          assignments: notices.rows,
          invitations: invitations.rows,
          calendarUpdates: calendarUpdates.rows,
          upcomingEvents: upcomingEvents.map(({ meeting_id, ...event }) => ({
            ...event,
            ...(meeting_id && { meeting_id }),
          })),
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
          modules: {
            ...existingModules,
            ...(meetingsAvailable && { meetings: true }),
            ...(chat && { chat: true }),
          },
          canCreateProject: modules.projects && snapshot.may_create_projects,
          warehouseLevel: snapshot.stock_level,
          canPublishWorkspaceEvent:
            modules.calendar && snapshot.may_publish_calendar,
          canReadMemberDirectory: snapshot.may_read_members,
          canReadMembershipAudit:
            membershipAdminEnabled && snapshot.may_read_membership_audit,
          canReadWorkspaceSettingsAudit:
            membershipAdminEnabled && snapshot.may_read_settings_audit,
          canManageInvitations:
            membershipAdminEnabled && snapshot.may_manage_invitations,
          canManageWorkspaceTeams:
            membershipAdminEnabled && snapshot.may_manage_teams,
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
      milestone = false,
      estimatedMinutes = null,
    } = taskFields(body);
    const input = body as {
      share_with_project?: unknown;
      parent_id?: unknown;
      recurrence?: unknown;
      meeting_action?: { meeting_id?: unknown; item_id?: unknown };
    };
    const source = input.meeting_action;
    if (
      source !== undefined &&
      (!source ||
        typeof source.meeting_id !== "string" ||
        !uuid.test(source.meeting_id) ||
        typeof source.item_id !== "string" ||
        !uuid.test(source.item_id))
    )
      throw new BadRequestException();
    const share = input.share_with_project;
    const parent = input.parent_id;
    const recurrence = recurrenceRule(input.recurrence);
    if (share !== undefined && typeof share !== "boolean")
      throw new BadRequestException("Invalid task sharing");
    if (
      parent !== undefined &&
      (typeof parent !== "string" || !uuid.test(parent))
    )
      throw new BadRequestException("Invalid task parent");
    if (source && (recurrence || share || parent))
      throw new BadRequestException("Invalid meeting action conversion");
    const fingerprint = [title, project, due, priority];
    if (source)
      fingerprint.push(
        "meeting_action",
        String(source.meeting_id).toLowerCase(),
        String(source.item_id).toLowerCase(),
      );
    // Keep receipts from clients that submitted the original task fields replayable.
    if (description || startsOn || tags.length || checklist.length)
      fingerprint.push(
        JSON.stringify({ description, startsOn, tags, checklist }),
      );
    if (share) fingerprint.push("share_with_project");
    if (milestone) fingerprint.push("milestone");
    if (estimatedMinutes !== null)
      fingerprint.push("estimated_minutes", String(estimatedMinutes));
    if (parent) fingerprint.push("parent", parent.toLowerCase());
    if (recurrence) fingerprint.push("recurrence", JSON.stringify(recurrence));
    return inWorkspace(
      session(req),
      workspace,
      "tasks",
      async (db, user) => {
        if (share || source)
          await requireTaskProjectMembership(db, workspace, project, user);
        if (source) {
          const {
            rows: [{ id }],
          } = await db
            .query<{ id: string | null }>(
              "SELECT lock_meeting_action_for_task($1,$2,$3,$4,$5) AS id",
              [workspace, source.meeting_id, source.item_id, project, title],
            )
            .catch(meetingError);
          if (id) {
            if (
              !(
                await db.query(
                  "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2",
                  [workspace, id],
                )
              ).rowCount
            )
              throw new NotFoundException();
            return { id };
          }
        }
        const { id, replay } = await reserveCreation(
          db,
          workspace,
          user,
          "task",
          req.get("idempotency-key"),
          fingerprint,
        );
        if (replay) {
          if (
            share &&
            !(
              await db.query(
                "SELECT 1 FROM tasks WHERE workspace_id=$1 AND id=$2 AND shared",
                [workspace, id],
              )
            ).rowCount
          )
            throw new NotFoundException();
          return recurrence
            ? { id, series_id: id, count: recurrence.count }
            : { id };
        }
        const schedule = {
          day: startsOn ?? due,
          lastDay: startsOn && startsOn !== due ? due : null,
          start: null,
          end: null,
          zone: null,
        } as const;
        const occurrences = recurrence
          ? expandCalendarSeries(schedule, recurrence).map(
              (instance) => instance.schedule,
            )
          : [schedule];
        for (const [index, time] of occurrences.entries()) {
          const taskId = index === 0 ? id : randomUUID();
          const { rows } = await db.query<{ version: number }>(
            `INSERT INTO tasks(workspace_id,owner_id,project_id,title,due,priority,id,description,starts_on,tags,checklist,milestone,
                         series_id,series_ordinal,series_size,estimated_minutes)
             SELECT workspace_id,$1,id,$2,$3,$4,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16
             FROM projects WHERE workspace_id=$5 AND id=$6 RETURNING version`,
            [
              user,
              title,
              time.lastDay ?? time.day,
              priority,
              workspace,
              project,
              taskId,
              description,
              startsOn ? time.day : null,
              tags,
              JSON.stringify(checklist),
              milestone,
              recurrence ? id : null,
              recurrence ? index + 1 : null,
              recurrence?.count ?? null,
              estimatedMinutes,
            ],
          );
          if (!rows[0]) throw new NotFoundException();
          if (share)
            await shareTaskWithProject(
              db,
              workspace,
              taskId,
              user,
              rows[0].version,
            );
          if (parent) await setTaskParent(db, workspace, taskId, parent, null);
        }
        if (source)
          await db
            .query("SELECT bind_meeting_action_task($1,$2,$3,$4)", [
              workspace,
              source.meeting_id,
              source.item_id,
              id,
            ])
            .catch(meetingError);
        return recurrence
          ? { id, series_id: id, count: recurrence.count }
          : { id };
      },
      { changeAccess: share === true },
    );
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
        `SELECT t.id,t.title,t.project_id,t.due,t.priority,t.shared,t.version,t.description,t.starts_on,t.tags,t.checklist,t.milestone,t.estimated_minutes,
          CASE WHEN visible_series.total=t.series_size THEN t.series_ordinal END AS series_ordinal,
          CASE WHEN visible_series.total=t.series_size THEN t.series_size END AS series_size
          FROM tasks t LEFT JOIN LATERAL (
            SELECT count(*) AS total FROM tasks member WHERE member.workspace_id=t.workspace_id AND member.series_id=t.series_id
          ) visible_series ON t.series_id IS NOT NULL
          WHERE t.workspace_id=$1 AND t.id=$2`,
        [workspace, id],
      );
      if (!details) throw new NotFoundException();
      const {
        milestone,
        series_ordinal,
        series_size,
        estimated_minutes,
        ...task
      } = details;
      return {
        ...task,
        ...(milestone && { milestone }),
        ...(estimated_minutes !== null && { estimated_minutes }),
        ...(series_ordinal !== null && { series_ordinal, series_size }),
      };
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
      milestone,
      estimatedMinutes,
    } = taskFields(body);
    expectedVersion(body.version);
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
          tags=coalesce($11,tags),checklist=coalesce($12,checklist),milestone=coalesce($13,milestone),
          estimated_minutes=CASE WHEN $14 THEN $15 ELSE estimated_minutes END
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
            milestone ?? null,
            estimatedMinutes !== undefined,
            estimatedMinutes,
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
      const result = await db
        .query(
          `UPDATE tasks SET completed_at=CASE WHEN $3::text='done' THEN coalesce(completed_at,now()) END,
        uncompleted_status=CASE WHEN $3='done' THEN 'todo'
          WHEN $5::boolean AND completed_at IS NULL AND uncompleted_status <> 'cancelled' THEN uncompleted_status
          ELSE $3 END,
        version=version+1 WHERE workspace_id=$1 AND id=$2 AND (NOT shared OR assignee_id=app_user_id()) AND version=$4 RETURNING version`,
          [workspace, id, status, body.version, body.done === false],
        )
        .catch((reason: unknown) => {
          if (
            reason instanceof Error &&
            "code" in reason &&
            reason.code === "PT422"
          )
            throw new UnprocessableEntityException(
              "Task transition blocked by workspace workflow",
            );
          throw reason;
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
}
