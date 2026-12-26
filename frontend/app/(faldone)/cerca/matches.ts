import { localEventDay, statusLabels, type TaskStatus } from "../../model";
import { compareText, msg, t } from "../../text";
import { fileSheet } from "../documenti/files";
import { measure } from "../magazzino/model";
import { projectCode } from "../progetti/project-list";
import { meetingScreen, projectScreen } from "../screen-link";
import { dayInSentence, dayMonthLabel, nearDayLabel, timeLabel } from "../week";

interface Common {
  id: string;
  title: string;
  project_id?: string | null;
  excerpt?: string | null;
}
export type Match = Common &
  (
    | { kind: "project"; code: string }
    | { kind: "task"; due: string; done: boolean; status: TaskStatus }
    | { kind: "note"; owned: boolean }
    | {
        kind: "file";
        folder: string | null;
        parent: string | null;
        downloadPath: string;
      }
    | { kind: "meeting"; starts_at: string }
    | {
        kind: "message";
        thread_id: string;
        thread_title: string;
        sequence: number;
        sent_at: string;
        author: string;
      }
    | { kind: "event"; event_day: string; starts_at: string | null }
    | {
        kind: "article";
        code: string;
        shape: string;
        unit: string;
        place: string | null;
        free: number;
      }
  );
export interface Page {
  items: Match[];
  next: string | null;
}

/** Kinds in the order of the page, with their name and their "all" label. */
export const kinds = {
  projects: [msg("Projects"), msg("All projects")],
  tasks: [msg("Tasks"), msg("All tasks")],
  notes: [msg("Notes"), msg("All notes")],
  files: [msg("Files"), msg("All files")],
  events: [msg("Events"), msg("All events")],
  meetings: [msg("Meetings"), msg("All meetings")],
  messages: [msg("Messages"), msg("All messages")],
  articles: [msg("Warehouse"), msg("All items")],
} as const;
export type Kind = keyof typeof kinds;
export type Groups = { groups: ({ type: Kind } & Page)[] };

/** Position of the text in the title, also when the case differs. */
export function find(title: string, query: string) {
  const lower = title.toLowerCase();
  // Some letters change length in lower case and would move the mark.
  return query && lower.length === title.length
    ? lower.indexOf(query.toLowerCase())
    : -1;
}

/** Titles that start with the text come first, then recent or open items. */
export function arrange(items: Match[], query: string) {
  // The warehouse also finds words that the title does not have, best first.
  if (items[0]?.kind === "article") return items;
  const place = ({ title }: Match) => {
    const at = find(title, query);
    return at === 0 ? 0 : at > 0 ? 1 : 2;
  };
  const time = (match: Match) =>
    match.kind === "message"
      ? match.sent_at
      : match.kind === "meeting"
        ? match.starts_at
        : match.kind === "event"
          ? match.event_day
          : "";
  const done = (match: Match) =>
    Number(
      match.kind === "task" && (match.done || match.status === "cancelled"),
    );
  return items.toSorted(
    (a, b) =>
      // The title of a message is its text, so only the date matters there.
      (a.kind === "message" ? 0 : place(a) - place(b)) ||
      done(a) - done(b) ||
      time(b).localeCompare(time(a)) ||
      compareText(a.title, b.title),
  );
}

/** Where a match opens: beside the search, on its screen or as a download. */
export function target(match: Match, workspace: string) {
  if (match.kind === "project")
    return { href: projectScreen(workspace, match.id) };
  if (match.kind === "meeting")
    return { href: meetingScreen(workspace, { meeting: match.id }) };
  if (match.kind === "message")
    return {
      href:
        "/messaggi?" +
        new URLSearchParams({
          w: workspace,
          thread: match.thread_id,
          message: String(match.sequence),
        }),
    };
  if (match.kind !== "file") return { sheet: match.kind + ":" + match.id };
  const sheet = fileSheet(match.downloadPath);
  return sheet ? { sheet } : { download: match.downloadPath };
}

/** Facts that tell similar results apart. */
export function facts(match: Match, today: string, zone: string) {
  const moment = (at: string) =>
    `${nearDayLabel(localEventDay(at, zone), today)}, ${timeLabel(at, zone)}`;
  switch (match.kind) {
    case "project":
      return [projectCode(match)];
    case "task":
      return [
        t(statusLabels[match.done ? "done" : match.status]),
        t("due {day}", { day: dayMonthLabel(match.due) }),
      ];
    case "note":
      return [match.owned ? t("Yours") : t("Someone else’s")];
    case "file":
      return [
        match.folder ??
          (match.parent
            ? t("Attached to {parent}", { parent: match.parent })
            : t("Attachment")),
      ];
    case "meeting":
      return [moment(match.starts_at)];
    case "message":
      return [
        match.author,
        dayInSentence(localEventDay(match.sent_at, zone), today) +
          ", " +
          timeLabel(match.sent_at, zone),
        match.thread_title,
      ];
    case "article":
      return [
        match.code,
        match.place,
        match.free > 0 ? measure(match.free, match.unit) : t("Out of stock"),
      ];
    case "event":
      return [
        match.starts_at
          ? moment(match.starts_at)
          : nearDayLabel(match.event_day, today) + ", " + t("all day"),
      ];
  }
}
