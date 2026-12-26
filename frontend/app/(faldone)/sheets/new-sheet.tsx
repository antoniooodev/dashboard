import { useRouter } from "next/navigation";
import type { Overview } from "../../model";
import { msg } from "../../text";
import type { Area } from "../art";
import { NewNoteSheet } from "../documenti/new-note-sheet";
import { NewProjectSheet } from "../progetti/project-form";
import { ScheduleSheet } from "../riunioni/schedule-sheet";
import { meetingScreen, projectScreen } from "../screen-link";
import { useSheetFrame } from "../sheet";
import { useWorkspace } from "../workspace";
import { AppointmentSheet } from "./event-form";
import { NewExpenseSheet } from "./expense-sheet";
import { ResourceSheet } from "./index";
import { NewTaskSheet } from "./task-form";

/** Everything that starts beside the screen, in the order of the menu. */
export const newKinds = [
  ["task", msg("Task"), "tasks", ({ modules }) => modules.tasks],
  ["event", msg("Event"), "calendar", ({ modules }) => modules.calendar],
  ["note", msg("Note"), "documents", ({ modules }) => modules.notes],
  ["expense", msg("Expense"), "expenses", ({ modules }) => modules.finance],
  [
    "meeting",
    msg("Meeting"),
    "meetings",
    ({ modules, canScheduleMeeting }) =>
      modules.meetings && canScheduleMeeting === true,
  ],
  [
    "project",
    msg("Project"),
    "projects",
    ({ modules, canCreateProject }) => modules.projects && canCreateProject,
  ],
  [
    "article",
    msg("Item"),
    "warehouse",
    ({ warehouseLevel }) => warehouseLevel === "manage",
  ],
] as const satisfies readonly (readonly [
  string,
  ReturnType<typeof msg>,
  Area,
  (overview: Overview) => boolean | undefined,
])[];
export type NewKind = (typeof newKinds)[number][0];

export const newSheetKind = "create:";
/** Starts from what was typed, and from the project on screen when there is one. */
export const newSheet = (kind: NewKind, title: string) =>
  newSheetKind +
  [
    kind,
    new URLSearchParams(location.search).get("project") ?? "",
    title.trim(),
  ].join("/");

/** A form for something new, which every screen can open beside itself. */
export function NewSheet({ sheet }: { sheet: string }) {
  const { id, today } = useWorkspace();
  const { replace } = useSheetFrame();
  const router = useRouter();
  const [kind, project = "", ...words] = sheet
    .slice(newSheetKind.length)
    .split("/");
  const title = words.join("/");
  switch (kind) {
    case "task":
      return (
        <NewTaskSheet
          title={title}
          project={project || undefined}
          created={replace}
        />
      );
    case "event":
      return (
        <AppointmentSheet
          title={title}
          project={project}
          day={today}
          created={replace}
        />
      );
    case "note":
      return <NewNoteSheet title={title} project={project} created={replace} />;
    case "expense":
      return (
        <NewExpenseSheet
          description={title}
          project={project}
          day={today}
          created={replace}
        />
      );
    case "article":
      return <ResourceSheet kind="article-new" id={title} created={replace} />;
    case "project":
      return (
        <NewProjectSheet
          title={title}
          created={(made) => router.push(projectScreen(id, made))}
        />
      );
    case "meeting":
      return (
        <ScheduleSheet
          title={title}
          project={project}
          saved={(meeting) =>
            router.push(meetingScreen(id, { meeting: meeting.id }))
          }
        />
      );
  }
  return null;
}
