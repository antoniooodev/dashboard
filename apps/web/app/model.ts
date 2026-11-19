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
export interface CalendarEvent {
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
  calendarUpdates: Pick<
    CalendarEvent,
    "id" | "title" | "event_day" | "cancelled" | "event_version"
  >[];
  invitations: Pick<
    CalendarEvent,
    "id" | "title" | "event_day" | "project_id"
  >[];
  assignments: { id: string; title: string; occurred_at: string }[];
  canCreateProject: boolean;
  modules: { projects: boolean; tasks: boolean; calendar: boolean };
  projects: Project[];
  tasks: Task[];
  trend: Day[];
}
export interface Profile {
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
