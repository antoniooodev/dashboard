import { statusLabels, type Project } from "../../model";
import { t } from "../../text";
import type { BoardTask, Names } from "./forest";

interface Chip {
  kind: "state" | "who" | "files" | "comments" | "milestone" | "event";
  /** The name of a drawing of ToDoTree. */
  icon?: string;
  text: string;
  title?: string;
}
export interface Extra {
  kind: "project" | "task";
  state?: string;
  locked?: boolean;
  chips: Chip[];
}

/** What the dashboard knows about the nodes, beyond what ToDoTree shows. */
export function readExtras(
  tasks: Map<string, BoardTask>,
  projects: Project[],
  events: Map<string, { text: string; title: string }>,
  names: Names,
): Record<string, Extra> {
  const extras: Record<string, Extra> = {};
  for (const { id } of projects) {
    const event = events.get(id);
    extras[id] = {
      kind: "project",
      chips: event ? [{ kind: "event", icon: "calendar", ...event }] : [],
    };
  }
  for (const task of tasks.values()) {
    const moving = ["in_progress", "in_review"].includes(task.status);
    const chips: Chip[] = [];
    if (moving)
      chips.push({ kind: "state", text: t(statusLabels[task.status]) });
    if (task.milestone)
      chips.push({ kind: "milestone", icon: "flag", text: t("Milestone") });
    if (task.assignee && !task.own)
      chips.push({ kind: "who", text: task.assignee });
    if (task.materials)
      chips.push({
        kind: "files",
        icon: "file",
        text: String(task.materials),
        title: t("Files and links"),
      });
    if (task.comments)
      chips.push({
        kind: "comments",
        icon: "note",
        text: String(task.comments),
        title: t("Comments"),
      });
    extras[names.node(task.id)] = {
      kind: "task",
      state: task.status,
      ...(!task.own && { locked: true }),
      chips,
    };
  }
  return extras;
}
