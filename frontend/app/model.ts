import { noteChange } from "./answers";
import type { Language } from "./languages";
import { priorities } from "./priorities";
import { dateFormat, type Message, msg, t } from "./text";
export interface Project {
  has_lead: boolean;
  can_manage: boolean;
  joined: boolean;
  id: string;
  name: string;
  category: string;
  color: string;
  /** Solid chosen for the project. Without one, the color decides. */
  shape?: string | null;
  total: number;
  completed: number;
  code: string;
  status: keyof typeof projectStatusLabels;
  starts_on: string | null;
  ends_on: string | null;
  workspace_team: { id: string; name: string } | null;
  visible_progress: { total: number; completed: number } | null;
}
export const projectStatusLabels = {
  planned: msg("Planned::state"),
  active: msg("Active"),
  on_hold: msg("Paused"),
  completed: msg("Completed::project"),
  cancelled: msg("Cancelled::project"),
  archived: msg("Archived::one"),
} as const;
export interface ProjectDetails extends Pick<
  Project,
  "id" | "name" | "category" | "color" | "shape"
> {
  code: string;
  description: string;
  status: keyof typeof projectStatusLabels;
  starts_on: string | null;
  ends_on: string | null;
  lead_name: string | null;
  workspace_team: { id: string; name: string } | null;
  can_edit: boolean;
  version: number;
}
export const statusLabels = {
  backlog: msg("To plan"),
  todo: msg("To do"),
  in_progress: msg("In progress"),
  in_review: msg("In review"),
  done: msg("Completed::task"),
  cancelled: msg("Cancelled::task"),
} as const;
export type TaskStatus = keyof typeof statusLabels;
export interface TaskWorkflow {
  revision: number;
  blocked_transitions: string[];
  can_manage: boolean;
}

export function taskTransitionAllowed(
  workflow: TaskWorkflow | undefined,
  from: TaskStatus,
  to: TaskStatus,
) {
  return !workflow?.blocked_transitions.includes(from + ":" + to);
}
export { priorities };
export const priorityLabels: Record<(typeof priorities)[number], Message> = {
  Urgente: msg("Urgent"),
  Alta: msg("High"),
  Media: msg("Medium"),
  Bassa: msg("Low"),
};
export const priorityLabel = (priority: string) =>
  t(priorityLabels[priority as (typeof priorities)[number]]);
export interface Task {
  shared: boolean;
  status: TaskStatus;
  id: string;
  project_id: string;
  title: string;
  priority: string;
  due: string;
  done: boolean;
  version: number;
  milestone?: boolean;
  starts_on?: string;
  estimated_minutes?: number;
}
export function isOpenTask(task: Task) {
  return !task.done && task.status !== "cancelled";
}
export interface ChecklistItem {
  id: string;
  text: string;
  checked: boolean;
}
export interface TaskDetails extends Pick<
  Task,
  | "id"
  | "title"
  | "project_id"
  | "due"
  | "priority"
  | "shared"
  | "version"
  | "milestone"
  | "estimated_minutes"
> {
  description: string;
  starts_on: string | null;
  tags: string[];
  checklist: ChecklistItem[];
  series_ordinal?: number;
  series_size?: number;
}
interface EventTiming {
  starts_at: string | null;
  ends_at: string | null;
  time_zone: string | null;
}
export function localEventDay(instant: string, zone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(instant));
}
export interface CalendarEvent extends EventTiming {
  external_provider?: "google" | "apple" | "microsoft" | "other";
  /** The connection that brings the event, and the name that the reader gave it. */
  feed_id?: string;
  feed_name?: string;
  meeting_id?: string;
  series_id?: string;
  series_ordinal?: number;
  series_size?: number;
  series_original_day?: string;
  last_day: string;
  description: string;
  cancelled: boolean;
  can_edit: boolean;
  event_version: number;
  id: string;
  title: string;
  visibility: "personal" | "project" | "workspace";
  project_id: string | null;
  event_day: string;
  response: "pending" | "accepted" | "tentative" | "declined" | null;
  version: number | null;
}

export function calendarDateLabel({
  event_day,
  last_day,
}: Pick<CalendarEvent, "event_day" | "last_day">) {
  return event_day === last_day
    ? displayDay(event_day)
    : dateFormat({ dateStyle: "medium", timeZone: "UTC" }).formatRange(
        new Date(event_day + "T00:00:00Z"),
        new Date(last_day + "T00:00:00Z"),
      );
}

export function calendarAudience(
  event: Pick<CalendarEvent, "project_id" | "visibility">,
  projects: Map<string, Project>,
) {
  if (event.visibility === "personal") return t("Personal");
  if (event.project_id)
    return projects.get(event.project_id)?.name ?? t("Project");
  return t("Business");
}
export interface Day {
  day: string;
  opened: number;
  closed: number;
}
export type MembershipStatus = "active" | "suspended" | "revoked";

export const workspaceModuleLabels = {
  calendar: msg("Calendar::module"),
  chat: msg("Chat"),
  finance: msg("Expenses"),
  meetings: msg("Meetings"),
  notes: msg("Notes"),
  projects: msg("Projects"),
  storage: msg("Files"),
  tasks: msg("Tasks"),
  warehouse: msg("Warehouse"),
};
export type WorkspaceModule = keyof typeof workspaceModuleLabels;

type WorkspaceBranding = {
  palette: string | null;
  monogram: string | null;
  logo_revision?: number;
};

export interface Overview {
  branding?: WorkspaceBranding;
  taskWorkflow?: TaskWorkflow;
  meetingsAvailable?: true;
  canScheduleMeeting?: true;
  metrics: {
    snapshotAt: string;
    projects: number | null;
    tasks: {
      open: number;
      completed: number;
      dueSoon: number;
      dueFrom: string;
      dueThrough: string;
    } | null;
    storage: { usedBytes: string; quotaBytes: string } | null;
    members: {
      registered: number;
      active: number;
      suspended: number;
      revoked: number;
    } | null;
    pendingInvitations: number | null;
  };
  calendarUpdates: (EventTiming &
    Pick<
      CalendarEvent,
      "id" | "title" | "event_day" | "last_day" | "cancelled" | "event_version"
    >)[];
  invitations: (EventTiming &
    Pick<
      CalendarEvent,
      "id" | "title" | "event_day" | "last_day" | "project_id"
    >)[];
  upcomingEvents: (EventTiming &
    Pick<
      CalendarEvent,
      | "id"
      | "title"
      | "event_day"
      | "last_day"
      | "project_id"
      | "visibility"
      | "meeting_id"
    >)[];
  assignments: { id: string; title: string; occurred_at: string }[];
  canCreateProject: boolean;
  /** What the reader may do in the warehouse. Null while it is off. */
  warehouseLevel: "read" | "move" | "manage" | null;
  canPublishWorkspaceEvent: boolean;
  canReadMemberDirectory: boolean;
  canReadMembershipAudit: boolean;
  canReadWorkspaceSettingsAudit: boolean;
  canManageInvitations: boolean;
  canManageWorkspaceTeams: boolean;
  canManageCalendarPublishers: boolean;
  canManageWorkspaceModules: boolean;
  canManageWorkspaceTimezone: boolean;
  workspaceTimezone: string;
  modules: Record<WorkspaceModule, boolean>;
  projects: Project[];
  tasks: Task[];
  trend: Day[];
  /** The cards of the numbers page, as the reader arranged them. */
  layout: { widgets: string[]; revision: number };
}
export interface Profile {
  account_id: string;
  /** Revision of the photo, when there is one. */
  photo?: number;
  language: Language;
  avatar_color: "violet" | "blue" | "teal" | "amber";
  event_reminders: boolean;
  event_reminder_minutes: number;
  event_quiet_hours: { start: string; end: string } | null;
  task_deadline_notices: boolean;
  calendar_notices: boolean;
  task_assignment_notices: boolean;
  finance_notices: boolean;
  timezone: string;
  version: number;
  name: string;
  workspaces: { id: string; name: string }[];
  delegated_workspaces?: { id: string; name: string }[];
  has_guest_projects?: true;
  personal_vault_preview_url?: string;
  can_manage_platform_workspaces?: true;
  can_manage_platform_holdings?: true;
  can_read_platform_audit?: true;
  can_read_platform_recovery?: true;
  can_review_platform_operations?: true;
  platform_ownership_role?: "owner" | "nominee";
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    /** What the service says about the refusal, when it says something. */
    readonly answer?: unknown,
  ) {
    super(String(status));
  }
}
export async function request<T>(
  path: string,
  options?: RequestInit,
  prefix = "/api/v1/",
): Promise<T> {
  const reads = !options?.method || options.method === "GET";
  if (!reads) noteChange();
  const response = await fetch(prefix + path, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...options?.headers },
  }).finally(() => {
    // What was read while the change was on its way may miss it.
    if (!reads) noteChange();
  });
  if (!response.ok)
    throw new ApiError(
      response.status,
      await response.json().catch(() => undefined),
    );
  return response.status === 204 ||
    !response.headers.get("content-type")?.includes("application/json")
    ? (undefined as T)
    : response.json();
}
export const displayDay = (day: string) =>
  dateFormat({ day: "numeric", month: "short" }).format(
    new Date(day + "T12:00:00"),
  );
