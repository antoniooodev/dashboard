import type { CalendarEvent } from "../model";
import type { Claim } from "./sheets/claim-sheet";
import { useResource } from "./workspace";

export interface WorkLog {
  id: string;
  task_id: string;
  task_title: string;
  project_id: string;
  worked_on: string;
  minutes: number;
  author: string | null;
}
export type Invitation = Pick<
  CalendarEvent,
  | "id"
  | "title"
  | "project_id"
  | "event_day"
  | "last_day"
  | "starts_at"
  | "ends_at"
  | "version"
>;
interface Group<T> {
  total: number;
  items: T[];
}
/** A count that found differences. Only managers of the warehouse see it. */
export interface CountReview {
  id: string;
  shelf: string;
  rack: boolean;
  author: string | null;
  lines: number;
}
export interface Attention {
  total: number;
  invitations: Group<Invitation>;
  work_logs: Group<WorkLog>;
  claims: Group<Claim>;
  counts: Group<CountReview>;
}

/** Everything that waits for the reader's own decision. */
export const useAttention = (workspace: string, revision: number) =>
  useResource<Attention>(`workspaces/${workspace}/attention`, revision);

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [
    ...(hours ? [hours === 1 ? "1 ora" : hours + " ore"] : []),
    ...(rest ? [rest === 1 ? "1 minuto" : rest + " minuti"] : []),
  ];
  return parts.join(" e ");
}
