import { request } from "../model";
import { type Message, msg, t } from "../text";
import type { Emblem } from "./art";

export type Source =
  | "calendar"
  | "assignment"
  | "deadline"
  | "finance"
  | "storage"
  | "chat"
  | "calls"
  | "transfers"
  | "notes"
  | "security";
export interface Notice {
  source: Source;
  id: string;
  kind: string;
  occurred_at: string | null;
  is_read: boolean;
  /** Account notices name no resource. */
  resource_id?: string;
  title?: string;
  due?: string | null;
  message_sequence?: number;
}
export interface NoticePage {
  items: Notice[];
  next: string | null;
}
export const noticeKinds: Record<string, Message> = {
  invitation: msg("Invitation"),
  updated: msg("Event changed"),
  cancelled: msg("Event cancelled"),
  assigned: msg("Task assigned"),
  due: msg("Due today"),
  overdue: msg("Past due"),
  expense_submitted: msg("To review"),
  expense_approved: msg("Approved"),
  expense_rejected: msg("Refused"),
  expense_cancelled: msg("Cancelled::expense"),
  expense_reimbursed: msg("Reimbursed"),
  storage_warning: msg("Almost used up"),
  storage_full: msg("Used up"),
  chat_message: msg("Message"),
  chat_mention: msg("You were mentioned in a message"),
  note_mention: msg("You were mentioned in a note"),
  call_missed: msg("Missed call"),
  transfer_received: msg("Sent you files"),
  transfer_accepted: msg("Accepted your files"),
  transfer_declined: msg("Declined your files"),
};
export type AccountEvent = keyof typeof accountEvents;
const accountEvents = {
  signed_in: msg("Sign-in::alert"),
  signed_out: msg("Sign-out"),
  session_revoked: msg("Device signed out"),
  new_browser: msg("Sign-in from a new kind of browser"),
  sign_in_burst: msg("Many sign-ins in a short time"),
};
export const accountEvent = (kind: string) =>
  t(accountEvents[kind as AccountEvent] ?? msg("Account event"));
export const sourceLabels: Record<Source, Message> = {
  calendar: msg("Events"),
  assignment: msg("Assigned tasks"),
  deadline: msg("Due dates"),
  finance: msg("Reimbursements"),
  storage: msg("Space for files"),
  chat: msg("Messages"),
  calls: msg("Calls"),
  transfers: msg("Files sent"),
  notes: msg("Notes"),
  security: msg("Account security"),
};
export const sourceObjects: Record<Source, Emblem> = {
  calendar: "calendar",
  assignment: "tasks",
  deadline: "hourglass",
  finance: "expenses",
  storage: "documents",
  chat: "messages",
  calls: "chats",
  transfers: "documents",
  notes: "book",
  security: "key",
};
const sheets: Partial<Record<Source, string>> = {
  calendar: "event",
  assignment: "task",
  deadline: "task",
  finance: "claim",
  notes: "note",
  transfers: "transfer",
};

export const noticeTitle = ({ source, kind, title }: Notice) =>
  source === "security"
    ? accountEvent(kind)
    : (title ?? t(sourceLabels[source]));

/** Where a notice leads: a window over the screen, or another screen. */
export function noticeTarget(
  { source, resource_id: resource, message_sequence }: Notice,
  workspace: string | undefined,
): { sheet?: string; href?: string } {
  const sheet = sheets[source];
  if (sheet && resource) return { sheet: `${sheet}:${resource}` };
  if (!workspace || source === "security") return {};
  return {
    href:
      (source === "chat" || source === "calls") && resource
        ? "/messaggi?" +
          new URLSearchParams({
            w: workspace,
            thread: resource,
            ...(message_sequence && { message: String(message_sequence) }),
          })
        : "/documenti?w=" + workspace,
  };
}

export const readNotice = ({ source, id }: Notice, workspace?: string) =>
  request(
    `me/notifications/${source}/${id}/read` +
      (source === "security" ? "" : "?workspace=" + workspace),
    { method: "PUT" },
  );
