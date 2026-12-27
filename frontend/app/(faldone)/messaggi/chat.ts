import { type Message as Phrase, msg, t } from "../../text";
import type { Area } from "../art";
import { request, statusLabels, type TaskStatus } from "../../model";
import { dayInSentence, eventDays, nearDayLabel, timeLabel } from "../week";
import type { PersonSummary } from "../person";
import { useKept } from "../workspace";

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
  /** Unread messages that name the reader. */
  mentions?: number;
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
  /** Grows when somebody edits or takes back a message. */
  content_revision?: number;
  pins?: Excerpt[];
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
  laugh: ["😄", msg("Funny")],
  wow: ["😮", msg("Surprised")],
  sad: ["😢", msg("Sorry to hear")],
  thanks: ["🙏", msg("Thank you")],
  eyes: ["👀", msg("Looking into it")],
  done: ["✅", msg("Done::reaction")],
} as const;
export type ReactionCode = keyof typeof reactions;
/** Beside a message. Its menu has them all. */
export const quickReactions = [
  "like",
  "heart",
  "done",
] as const satisfies ReactionCode[];
export interface Reaction {
  code: ReactionCode;
  count: number;
  mine: boolean;
  /** The others who chose it. */
  people?: string[];
}
/** The beginning of a message shown away from its place. */
export interface Excerpt {
  seq: number;
  author: string;
  own?: boolean;
  body?: string;
  removed?: true;
}
export const excerptWords = ({ removed, body }: Excerpt) =>
  removed ? t("Message removed") : body;
export interface Message {
  seq: number;
  author: string;
  author_id?: string;
  own: boolean;
  body: string;
  sent_at: string;
  removed?: true;
  edited?: true;
  reply?: Excerpt;
  mentions?: { id: string; name: string }[];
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
  useKept<T>(path, revision, chatPrefix);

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
