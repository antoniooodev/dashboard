export const accountEventLabels = {
  signed_in: "Accesso effettuato",
  signed_out: "Disconnessione",
  session_revoked: "Sessione revocata",
  new_browser: "Accesso da un nuovo tipo di browser",
  sign_in_burst: "Più accessi in un breve intervallo",
};

export interface Project {
  has_lead: boolean;
  can_manage: boolean;
  joined: boolean;
  id: string;
  name: string;
  category: string;
  color: string;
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
  planned: "Pianificato",
  active: "Attivo",
  on_hold: "In pausa",
  completed: "Completato",
  cancelled: "Annullato",
  archived: "Archiviato",
} as const;
export interface ProjectDetails extends Pick<
  Project,
  "id" | "name" | "category" | "color"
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
  backlog: "Da pianificare",
  todo: "Da fare",
  in_progress: "In corso",
  in_review: "In revisione",
  done: "Completata",
  cancelled: "Annullata",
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
export type TaskFilter = "Aperte" | "Completate" | "In scadenza" | "Tutte";
export const priorities = ["Urgente", "Alta", "Media", "Bassa"] as const;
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
export interface EventTiming {
  starts_at: string | null;
  ends_at: string | null;
  time_zone: string | null;
}
export function scheduleLabel(event: EventTiming, zone: string) {
  if (!event.starts_at || !event.ends_at) return "";
  const format = new Intl.DateTimeFormat("it-IT", {
    year: "numeric",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: [event.starts_at, event.ends_at].some(
      (instant) => new Date(instant).getUTCSeconds() !== 0,
    )
      ? "2-digit"
      : undefined,
    timeZone: zone,
    timeZoneName: "shortOffset",
  });
  return (
    format.format(new Date(event.starts_at)) +
    " – " +
    format.format(new Date(event.ends_at))
  );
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
  external_provider?: "google" | "microsoft";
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

const calendarDateRange = new Intl.DateTimeFormat("it-IT", {
  dateStyle: "medium",
  timeZone: "UTC",
});

export function calendarDateLabel({
  event_day,
  last_day,
}: Pick<CalendarEvent, "event_day" | "last_day">) {
  return event_day === last_day
    ? displayDay(event_day)
    : calendarDateRange.formatRange(
        new Date(event_day + "T00:00:00Z"),
        new Date(last_day + "T00:00:00Z"),
      );
}

export function calendarAudience(
  event: Pick<CalendarEvent, "project_id" | "visibility">,
  projects: Map<string, Project>,
) {
  if (event.visibility === "personal") return "Personale";
  if (event.project_id)
    return projects.get(event.project_id)?.name ?? "Progetto";
  return "Aziendale";
}
export interface Day {
  day: string;
  opened: number;
  closed: number;
}
export type MembershipStatus = "active" | "suspended" | "revoked";

export const workspaceModuleLabels = {
  calendar: "Calendario",
  chat: "Chat",
  finance: "Spese",
  meetings: "Riunioni",
  notes: "Note",
  projects: "Progetti",
  storage: "File",
  tasks: "Attività",
};
export type WorkspaceModule = keyof typeof workspaceModuleLabels;

export const dashboardWidgetLabels = {
  activity: "Andamento attività",
  events: "Prossimi eventi",
  tasks: "Le mie attività",
  deadlines: "In agenda",
  projects: "Progetti",
};
export type DashboardWidget = keyof typeof dashboardWidgetLabels;
export type DashboardLayout = { widgets: DashboardWidget[]; revision: number };
export type WorkspaceBranding = {
  palette: "iris" | "blue" | "teal" | null;
  monogram: string | null;
  logo_revision?: number;
};

export interface Overview {
  layout: DashboardLayout;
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
}
export interface Profile {
  account_id: string;
  language: "it" | "en";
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
  constructor(readonly status: number) {
    super(String(status));
  }
}
export async function request<T>(
  path: string,
  options?: RequestInit,
  prefix = "/api/v1/",
): Promise<T> {
  const response = await fetch(prefix + path, {
    ...options,
    cache: "no-store",
    headers: { "Content-Type": "application/json", ...options?.headers },
  });
  if (!response.ok) throw new ApiError(response.status);
  return response.status === 204 ||
    !response.headers.get("content-type")?.includes("application/json")
    ? (undefined as T)
    : response.json();
}
export const displayDay = (day: string) =>
  new Date(day + "T12:00:00").toLocaleDateString("it-IT", {
    day: "numeric",
    month: "short",
  });
