import { useEffect, useState } from "react";
import { type Message as Phrase, msg, t } from "../../text";
import type { Area } from "../art";
import { request, statusLabels, type TaskStatus } from "../../model";
import { dayInSentence, eventDays, nearDayLabel, timeLabel } from "../week";
import type { PersonSummary } from "../person";
import { useResource } from "../workspace";

export const chatPrefix = "/api/chat/v1/";

export type Person = PersonSummary;
export interface Thread {
  id: string;
  title: string;
  is_group: boolean;
  is_channel?: true;
  project_id: string | null;
}
export interface ThreadSummary extends Thread {
  last_seq: number;
  unread: number;
  last?: { author?: string; own?: boolean; body?: string; removed?: true };
  /** The other person in a direct conversation. */
  person?: Person;
}
export interface ThreadDetail extends Thread {
  participants: string[];
  /** Missing while a server older than this page is still running. */
  people?: Person[];
  can_manage_channel?: boolean;
  moderation_revision?: number;
  contact?: { blocked: boolean; revision: number; can_exchange: boolean };
  presence_available?: true;
}
export type LinkKind = "task" | "note" | "meeting";
export interface LinkedItem {
  kind: LinkKind;
  id: string;
  title: string;
  project_id: string | null;
  /** Only the reader can open the item. */
  private: boolean;
  due?: string;
  status?: TaskStatus;
  starts_at?: string;
  ends_at?: string;
  state?: string;
  removable?: boolean;
}
export interface FileItem {
  id: string;
  name: string;
}
/** Emoji on screen, name for assistive technology and tooltips. */
export const reactions = {
  like: ["👍", msg("Agree")],
  heart: ["❤️", msg("Heart")],
  celebrate: ["🎉", msg("Celebrate")],
} as const;
export type ReactionCode = keyof typeof reactions;
export interface Reaction {
  code: ReactionCode;
  count: number;
  mine: boolean;
}
export interface Message {
  seq: number;
  author: string;
  author_id?: string;
  own: boolean;
  body: string;
  sent_at: string;
  removed?: true;
  reactions?: Reaction[];
  files?: FileItem[];
  links?: LinkedItem[];
}
export interface MessagePage {
  thread: ThreadDetail;
  messages: Message[];
  next: number | null;
}
export interface Resources {
  links: (LinkedItem & { seq: number })[];
  files: (FileItem & { seq: number })[];
}

export const chatRequest = <T>(path: string, options?: RequestInit) =>
  request<T>(path, options, chatPrefix);
export const useChat = <T>(path: string | null, revision: number) =>
  useResource<T>(path, revision, chatPrefix);

/** Counts server signals, so that open data is read again after a change. */
export function useChatSignals(workspace: string) {
  const [state, setState] = useState({ revision: 0, live: true });
  useEffect(() => {
    let stream: EventSource;
    let timer: ReturnType<typeof setTimeout>;
    const update = () =>
      setState(({ revision, live }) => ({ revision: revision + 1, live }));
    function listen() {
      stream = new EventSource(`${chatPrefix}workspaces/${workspace}/events`);
      stream.addEventListener("update", update);
      // A confirmed sign-in replaces the session and ends its stream. The new
      // session opens another one, which the service refuses without access.
      stream.addEventListener("revoked", () => {
        stream.close();
        timer = setTimeout(() => {
          update();
          listen();
        }, 1500);
      });
      stream.onopen = () => setState((state) => ({ ...state, live: true }));
      stream.onerror = () => setState((state) => ({ ...state, live: false }));
    }
    listen();
    document.addEventListener("visibilitychange", update);
    return () => {
      clearTimeout(timer);
      stream.close();
      document.removeEventListener("visibilitychange", update);
    };
  }, [workspace]);
  return state;
}

export const linkLabels: Record<LinkKind, Phrase> = {
  task: msg("Tasks"),
  note: msg("Note"),
  meeting: msg("Meeting"),
};
/** Area whose object stands for a linked item. */
export const linkAreas = {
  task: "tasks",
  note: "documents",
  meeting: "meetings",
} as const satisfies Record<LinkKind, Area>;
/** Sheet that shows a linked item. A meeting opens as its calendar event. */
export const linkSheet = ({ kind, id }: LinkedItem) =>
  (kind === "meeting" ? "event" : kind) + ":" + id;

export function linkDetail(item: LinkedItem, today: string, zone: string) {
  const parts: string[] = [];
  if (item.status) parts.push(t(statusLabels[item.status]));
  if (item.due)
    parts.push(t("due {day}::linked", { day: near(item.due, today) }));
  if (item.starts_at && item.ends_at) {
    const [day] = eventDays(
      {
        event_day: "",
        last_day: "",
        starts_at: item.starts_at,
        ends_at: item.ends_at,
      },
      zone,
    );
    parts.push(
      item.state === "cancelled"
        ? t("Cancelled::meeting")
        : t("{day} at {time}", {
            day: nearDayLabel(day, today),
            time: timeLabel(item.starts_at, zone),
          }),
    );
  }
  if (item.private)
    parts.push(parts.length ? t("only yours") : t("Only yours::one"));
  return parts.join(", ");
}
const near = (day: string, today: string) => dayInSentence(day, today);

export const fileAddress = (
  workspace: string,
  thread: string,
  seq: number,
  file: string,
) =>
  `/api/v1/workspaces/${workspace}/chat/threads/${thread}/messages/${seq}/files/${file}`;

export const chatErrors = {
  409: msg(
    "There is no one left in the conversation who can read, or something has changed. Check and try again.",
  ),
  423: msg("Direct messages between you are suspended."),
  429: msg(
    "You’ve sent many messages in a short time. Try again in 30 seconds.",
  ),
};

/** The first sentence of a message is a good first title for a task. */
export function taskTitle(body: string) {
  const [first] = body.trim().split(/(?<=[.!?])\s|\n/, 1);
  const title = first.replace(/[.,;:]+$/, "");
  return title.length > 120 ? title.slice(0, 119).trimEnd() + "…" : title;
}
