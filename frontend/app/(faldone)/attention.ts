import type { CalendarEvent } from "../model";
import { t } from "../text";
import { useChatSignals } from "./messaggi/signals";
import type { Claim } from "./sheets/claim-sheet";
import { useKept } from "./workspace";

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
  /** Files that people sent, until the reader accepts them. */
  transfers: Group<{
    id: string;
    sender: string;
    message: string;
    items: { name: string; size: number }[];
  }>;
}

/**
 * Everything that waits for the reader's own decision. With `live` it follows
 * the signals of the workspace, which need its messages to be on.
 */
export function useAttention(
  workspace: string,
  revision: number,
  live = false,
) {
  const signals = useChatSignals(live ? workspace : null);
  return useKept<Attention>(
    `workspaces/${workspace}/attention`,
    revision + signals.revision,
  );
}

export function durationLabel(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const parts = [
    ...(hours
      ? [hours === 1 ? t("1 hour") : t("{hours} hours", { hours })]
      : []),
    ...(rest
      ? [rest === 1 ? t("1 minute") : t("{minutes} minutes", { minutes: rest })]
      : []),
  ];
  return parts.join(" ");
}
