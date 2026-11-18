export interface Project {
  id: string;
  name: string;
  category: string;
  color: string;
  total: number;
  completed: number;
}
export interface Task {
  id: string;
  project_id: string;
  title: string;
  priority: string;
  due: string;
  done: boolean;
  version: number;
}
export interface Day {
  day: string;
  opened: number;
  closed: number;
}
export interface Overview {
  projects: Project[];
  tasks: Task[];
  trend: Day[];
}
export interface Profile {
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
export const localDate = (date = new Date()) =>
  [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, "0"),
    String(date.getDate()).padStart(2, "0"),
  ].join("-");
export const displayDay = (day: string) =>
  new Date(day + "T12:00:00").toLocaleDateString("it-IT", {
    day: "numeric",
    month: "short",
  });
