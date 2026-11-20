export const accountEventLabels = {
  signed_in: "Accesso effettuato",
  signed_out: "Disconnessione",
  session_revoked: "Sessione revocata",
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
}
export function isOpenTask(task: Task) {
  return !task.done && task.status !== "cancelled";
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
  last_day: string;
  description: string;
  cancelled: boolean;
  event_version: number;
  id: string;
  title: string;
  project_id: string;
  event_day: string;
  response: "pending" | "accepted" | "tentative" | "declined";
  version: number;
}
export interface Day {
  day: string;
  opened: number;
  closed: number;
}
export interface Overview {
  calendarUpdates: (EventTiming &
    Pick<
      CalendarEvent,
      "id" | "title" | "event_day" | "cancelled" | "event_version"
    >)[];
  invitations: (EventTiming &
    Pick<CalendarEvent, "id" | "title" | "event_day" | "project_id">)[];
  assignments: { id: string; title: string; occurred_at: string }[];
  canCreateProject: boolean;
  modules: {
    projects: boolean;
    tasks: boolean;
    calendar: boolean;
    notes: boolean;
    storage: boolean;
  };
  projects: Project[];
  tasks: Task[];
  trend: Day[];
}
export interface Profile {
  event_reminders: boolean;
  task_deadline_notices: boolean;
  timezone: string;
  version: number;
  name: string;
  workspaces: { id: string; name: string }[];
}
export class ApiError extends Error {
  constructor(readonly status: number) {
    super(String(status));
  }
}
export async function request<T>(
  path: string,
  options?: RequestInit,
): Promise<T> {
  const response = await fetch("/api/v1/" + path, {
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
