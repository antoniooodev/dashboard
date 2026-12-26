import { localEventDay, statusLabels, type TaskStatus } from "../../model";
import { fileSheet } from "../documenti/files";
import { measure } from "../magazzino/model";
import { projectCode } from "../progetti/project-list";
import { meetingScreen, projectScreen } from "../screen-link";
import { dayMonthLabel, nearDayLabel, sentence, timeLabel } from "../week";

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
  projects: ["Progetti", "Tutti i progetti"],
  tasks: ["Attività", "Tutte le attività"],
  notes: ["Note", "Tutte le note"],
  files: ["File", "Tutti i file"],
  events: ["Appuntamenti", "Tutti gli appuntamenti"],
  meetings: ["Riunioni", "Tutte le riunioni"],
  messages: ["Messaggi", "Tutti i messaggi"],
  articles: ["Magazzino", "Tutti gli articoli"],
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
      a.title.localeCompare(b.title, "it"),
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
    `${sentence(nearDayLabel(localEventDay(at, zone), today))}, ${timeLabel(at, zone)}`;
  switch (match.kind) {
    case "project":
      return [projectCode(match)];
    case "task":
      return [
        statusLabels[match.done ? "done" : match.status],
        "entro il " + dayMonthLabel(match.due),
      ];
    case "note":
      return [match.owned ? "Tua" : "Di un’altra persona"];
    case "file":
      return [
        match.folder ??
          (match.parent ? "Allegato a " + match.parent : "Allegato"),
      ];
    case "meeting":
      return [moment(match.starts_at)];
    case "message":
      return [
        match.author,
        moment(match.sent_at).toLowerCase(),
        match.thread_title,
      ];
    case "article":
      return [
        match.code,
        match.place,
        match.free > 0 ? measure(match.free, match.unit) : "Finito",
      ];
    case "event":
      return [
        match.starts_at
          ? moment(match.starts_at)
          : sentence(nearDayLabel(match.event_day, today)) +
            ", tutto il giorno",
      ];
  }
}
